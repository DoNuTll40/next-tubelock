"""Optional offline recognizer. Reads mono PCM and a JSON list of absolute ms ranges."""
import json
import os
import sys
import wave

os.environ["HF_HUB_OFFLINE"] = "1"
import numpy as np
from faster_whisper import WhisperModel


def review(path, language, model_name, windows):
    model = WhisperModel(model_name, device="cpu", compute_type="int8",
                         cpu_threads=4, local_files_only=True)
    with wave.open(path, "rb") as source:
        if (source.getnchannels(), source.getframerate(), source.getsampwidth()) != (1, 16000, 2):
            raise ValueError("Expected mono 16 kHz PCM16")
        for start, end in windows:
            source.setpos(start * 16)
            audio = np.frombuffer(source.readframes((end - start) * 16), "<i2").astype(np.float32) / 32768
            scale = min(4, 0.85 / max(0.01, float(np.max(np.abs(audio)))))
            segments, _ = model.transcribe(audio * scale, language=language, beam_size=3,
                vad_filter=False, word_timestamps=True, condition_on_previous_text=False,
                temperature=0, repetition_penalty=1.15, no_repeat_ngram_size=4)
            cues = []
            for segment in segments:
                words = [{"startMs": start + round(w.start * 1000),
                          "endMs": min(end, start + round(w.end * 1000)),
                          "text": w.word, "confidence": round(float(w.probability), 4)}
                         for w in segment.words]
                if words and segment.text.strip():
                    cues.append(dict(startMs=words[0]["startMs"], endMs=words[-1]["endMs"],
                                     text=segment.text.strip(), words=words,
                                     noSpeech=round(float(segment.no_speech_prob), 4)))
            print(json.dumps(dict(start=start, end=end, cues=cues)), flush=True)


if __name__ == "__main__":
    review(*sys.argv[1:], json.load(sys.stdin))
