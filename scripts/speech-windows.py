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


def scores(source):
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
    for i, probability in enumerate(scores(audio)):
        if probability >= 0.55 or min(previous, probability) >= 0.18:
            start = max(0, (i - 1) * 32)
            end = (i + 1) * 32
            if intervals and start - intervals[-1][1] <= 320:
                intervals[-1][1] = end
            else:
                intervals.append([start, end])
        previous = probability
    print(json.dumps(intervals))
