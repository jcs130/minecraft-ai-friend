"""Offline sanity checks for the isolated SVC playback verifier."""
import array
from pathlib import Path
import sys
import unittest

sys.path.insert(0,str(Path(__file__).resolve().parent))
from speech import transcription_windows


class TestWindows(unittest.TestCase):
    def test_whole_packet_coverage(self):
        for n in (1,299,300,301,324,384,599,600,601,750,899,932,1203):
            with self.subTest(n=n):
                chunks=list(transcription_windows(array.array("h",[42])*(960*n)))
                self.assertEqual(len(chunks),(n+299)//300)
                self.assertEqual([i for a,b in chunks for i in range(a,b)],list(range(n)))
                self.assertTrue(all(1<=b-a<=300 for a,b in chunks))

    def test_pause_over_mid_speech(self):
        tone=array.array("h",[3000,-3000])*480
        quiet=array.array("h",[0])*960
        samples=tone*173+quiet*4+tone*147
        original=samples.tobytes()
        self.assertEqual(list(transcription_windows(samples)),[(0,175),(175,324)])
        self.assertEqual(samples.tobytes(),original)

    def test_incomplete_audio(self):
        for n in (0,959,961):
            with self.assertRaises(ValueError):
                list(transcription_windows(array.array("h",[0])*n))


if __name__=="__main__":
    unittest.main()
