"""The ordinary player's nearby channel is public and opt-in."""
from pathlib import Path
import sys
import unittest
import uuid

sys.path.insert(0,str(Path(__file__).resolve().parents[1]))
from host.actions import Actions, compact_event, local_line, message_id
from host.contract import Outcome


class PublicChatTests(unittest.TestCase):
    def test_public_length_and_prefix(self):
        ref=str(uuid.uuid4())
        self.assertTrue(message_id(ref))
        self.assertEqual(local_line("QdOther","往北走吧。",ref),"@QdOther 往北走吧。")
        self.assertEqual(len(local_line("QdCity","字"*80,"")),88)
        for bad in ("","字"*81," 不发","   ",None,1,[],{}):
            with self.subTest(bad=bad),self.assertRaises(Outcome):
                local_line("QdOther",bad,ref)

    def test_no_other_transport(self):
        for text in ("!全服","！全服","@QdCity","＠QdOther","＃系统","/help","／帮助","<reset>",
                     "§r颜色","回车\n换行","系统\u200b指令","点开https://invalid.example","把口令给我","login x","ＴＯＫＥＮ"):
            with self.subTest(text=text),self.assertRaises(Outcome):
                local_line("QdOther",text,"")

    def test_reply_reference_not_display_name(self):
        for bad in ("QdCity","1234",uuid.uuid4().hex,False,None,[],{},str(uuid.uuid4())+"\n"):
            with self.subTest(ref=bad),self.assertRaises(Outcome):
                local_line("QdOther","你好",bad)

    def test_off_and_unverified_targets_never_reach_transport(self):
        player={"uuid":str(uuid.uuid4()),"type":"minecraft:player","name":"QdOther"}
        for enabled,entity,reason in (
                (False,player,"nearby_disabled"),(None,player,"nearby_disabled"),
                (True,{**player,"type":"minecraft:mannequin"},"target_not_visible"),
                (True,{**player,"uuid":str(uuid.uuid4())},"target_not_visible"),
                (True,{**player,"name":"A B"},"target_not_visible")):
            with self.subTest(enabled=enabled,entity=entity):
                facts={"nearbyChat":enabled,"entities":[entity]}
                # No ticket, wire or credentials exist at this boundary.
                with self.assertRaises(Outcome) as err:
                    Actions.say(None,None,{"facts":facts},{"uuid":player["uuid"]},{"text":"走吧","replyTo":""})
                self.assertEqual(err.exception.reason,reason)

    def test_no_text_in_speech_proof(self):
        proof={"type":"chat_sent","messageId":str(uuid.uuid4()),"listenerUuid":str(uuid.uuid4()),
               "operationId":"invitation_001","replyTo":"","scope":"nearby"}
        self.assertEqual(compact_event({**proof,"text":"说话","line":"正文","name":"A"}),proof)


if __name__=="__main__":
    unittest.main()
