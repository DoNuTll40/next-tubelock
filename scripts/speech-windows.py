"""Stream mono 16 kHz PCM through Silero, returning speech intervals in ms."""
import json
import sys
import wave
from importlib.metadata import distribution

import numpy as np
import onnxruntime as ort

model = distribution("silero-vad").locate_file("silero_vad/data/silero_vad_16k_sequence.onnx")
options = ort.SessionOptions()
options.intra_op_num_threads = 1
session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])


def acoustic_activity(levels):
    """Candidate regions only. Never use energy alone to validate primary ASR."""
    levels = np.concatenate(levels) if levels else np.empty(0)
    spans = []
    for offset in range(0, len(levels), 256):
        block = levels[offset:offset + 256]
        nearby = levels[max(0, offset - 128):offset + 384]
        floor = max(0.00025, np.percentile(nearby, 15) * 2.0)
        for index in np.flatnonzero(block >= floor):
            start = int(offset + index) * 32
            if spans and start - spans[-1][1] <= 128:
                spans[-1][1] = start + 32
            else:
                spans.append([start, start + 32])
    return [span for span in spans if span[1] - span[0] >= 160]


def scores(source, levels):
    # Two independent recurrent states. Boost only the detector's second input,
    # so faint speech can survive without imposing a volume cutoff on whispers.
    states = [dict(h=np.zeros((1, 1, 128), np.float32), c=np.zeros((1, 1, 128), np.float32))
              for _ in range(2)]
    context = np.zeros(64, np.float32)
    while raw := source.readframes(512 * 512):
        samples = np.frombuffer(raw, dtype="<i2").astype(np.float32) / 32768
        block = np.concatenate((context, np.pad(samples, (0, -len(samples) % 512))))
        context = block[-64:].copy()
        frames = np.lib.stride_tricks.sliding_window_view(block, 576)[::512]
        # Measure 156–3750 Hz energy independently of both Silero passes.
        band = np.fft.rfft(frames[:, 64:] * np.hanning(512), axis=1)[:, 5:121]
        levels.append(np.sqrt(np.sum(np.abs(band) ** 2, axis=1)) / 256)
        outputs = []
        for gain, state in zip((1, 8), states):
            values = np.ascontiguousarray(np.clip(frames * gain, -1, 1))
            probs, state["h"], state["c"] = session.run(None, {"input": values, **state})
            outputs.append(probs)
        yield from np.maximum(*outputs)


with wave.open(sys.argv[1], "rb") as audio:
    if audio.getparams()[:3] != (1, 2, 16000):
        raise ValueError("Expected 16 kHz mono signed 16-bit WAV")
    intervals = []
    # 32 ms frames. Retain short responses; reject isolated low-confidence spikes.
    previous = 0
    levels = []
    for i, probability in enumerate(scores(audio, levels)):
        if probability >= 0.55 or min(previous, probability) >= 0.18:
            start = max(0, (i - 1) * 32)
            end = (i + 1) * 32
            if intervals and start - intervals[-1][1] <= 320:
                intervals[-1][1] = end
            else:
                intervals.append([start, end])
        previous = probability
    print(json.dumps(dict(intervals=intervals, activity=acoustic_activity(levels))))
