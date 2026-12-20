"""Offline audience and microphone tests. Uses only generated samples and fake decoders."""
from pathlib import Path
import subprocess
import sys
import tempfile

root = Path(__file__).resolve().parent
sys.path.insert(0, str(root.parent))
from build import jdk

with tempfile.TemporaryDirectory(dir=root) as tmp:
    subprocess.run([jdk("javac"), "--release", "25", "-d", tmp, "-encoding", "UTF-8",
                    root / "src/main/java/city/qideng/voice/VoiceGate.java",
                    root / "src/main/java/city/qideng/voice/VoiceInput.java",
                    root / "src/main/java/city/qideng/voice/VoiceAddress.java",
                    root / "src/test/java/city/qideng/voice/VoiceAddressTest.java",
                    root / "src/main/java/city/qideng/voice/Phrases.java",
                    root / "src/test/java/city/qideng/voice/PhrasesTest.java",
                    root / "src/test/java/city/qideng/voice/VoiceInputTest.java",
                    root / "src/test/java/city/qideng/voice/VoiceGateTest.java"], check=True)
    subprocess.run([jdk("java"), "-cp", tmp, "city.qideng.voice.VoiceGateTest"], check=True)
    subprocess.run([jdk("java"), "-cp", tmp, "city.qideng.voice.VoiceInputTest"], check=True)
    subprocess.run([jdk("java"), "-cp", tmp, "city.qideng.voice.VoiceAddressTest"], check=True)
    subprocess.run([jdk("java"), "-cp", tmp, "city.qideng.voice.PhrasesTest"], check=True)
