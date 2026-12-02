from contextlib import nullcontext
from pathlib import Path
from tempfile import TemporaryDirectory
import unittest

from test_skills import Body, Control, SkillSequence, compile_step
from agent_mc_harness.journal import ActionJournal
from agent_mc_harness.models import ActionReceipt, BodySnapshot


class RelativeGotoTest(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        temp = TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.journal = ActionJournal(Path(temp.name) / 'actions.sqlite3')
        self.addCleanup(self.journal.close)
        self.body = Body()
        self.sequence = self.controller()

    def controller(self):
        return SkillSequence(self.body, self.journal, 'relative-goto-qa', Control(), nullcontext, lambda _: None)

    async def test_each_goal_resolves_against_its_current_body_position(self):
        self.body.position = {'x': -1.2, 'y': 81.9, 'z': -3.2}
        steps = [
            {'skill': 'goto', 'at': ['~+6', '~', 8], 'dimension': 'overworld'},
            {'skill': 'goto', 'at': ['~-5', 81, '~-4']},
        ]
        self.sequence.submit('relative_chain', steps)
        await self.sequence.task
        self.assertEqual([action.args for action in self.body.calls], [
            {'x': 4, 'y': 81, 'z': 8}, {'x': -1, 'y': 81, 'z': 4},
        ])
        self.assertEqual(self.sequence.state()['steps_completed'], 2)
        self.assertEqual(self.journal.action('relative-goto-qa', 'relative_chain').args['steps'], steps)

    async def test_dimension_mismatch_and_unavailable_origin_do_not_dispatch(self):
        steps = [{'skill': 'goto', 'at': ['~', '~', '~+1'], 'dimension': 'the_nether'}]
        self.sequence.submit('wrong_dimension', steps)
        await self.sequence.task
        self.assertEqual(self.sequence.state()['reason'], 'goto_dimension_mismatch')
        self.body.position = None
        self.sequence.submit('missing_origin', [{'skill': 'goto', 'at': ['~', '~', '~+1']}])
        await self.sequence.task
        self.assertEqual(self.sequence.state()['reason'], 'relative_goto_origin_unavailable')
        self.assertEqual(self.body.calls, [])

    async def test_out_of_range_resolved_target_is_rejected_before_dispatch(self):
        self.body.position = {'x': 30_000_000.0, 'y': 81.0, 'z': 0.0}
        self.sequence.submit('outside_world', [{'skill': 'goto', 'at': ['~1', '~', '~']}])
        await self.sequence.task
        self.assertEqual(self.sequence.state()['reason'], 'relative_goto_target_out_of_range')
        self.assertEqual(self.body.calls, [])

    async def test_late_success_reads_the_original_absolute_goal(self):
        self.body.position = {'x': 10.0, 'y': 81.0, 'z': -7.0}
        self.body.outcome = 'unknown'
        steps = [{'skill': 'goto', 'at': ['~-3', '~', '~'], 'dimension': 'overworld'}]
        self.sequence.submit('relative_late', steps)
        await self.sequence.task
        child = self.body.calls[0]
        self.assertEqual(self.sequence.state()['status'], 'unknown')
        self.body.position = child.args

        async def late_result(request_id):
            self.assertEqual(request_id, child.request_id)
            self.assertEqual(self.body.original.args, {'x': 7, 'y': 81, 'z': -7})
            return ActionReceipt(request_id=request_id, verb='move', status='completed', terminal=True)

        self.body.result = late_result
        receipt = await self.controller().read_back('relative_late')
        self.assertEqual(receipt['status'], 'completed')
        self.assertEqual(receipt['steps_completed'], 1)
        self.assertEqual(len(self.body.calls), 1)

    async def test_late_success_in_a_different_dimension_stays_unknown(self):
        self.body.outcome = 'unknown'
        self.sequence.submit('wrong_dimension_late', [{'skill': 'goto', 'at': ['~1', '~', '~']}])
        await self.sequence.task
        child = self.body.calls[0]

        async def late_result(request_id):
            return ActionReceipt(request_id=request_id, verb='move', status='completed', terminal=True)

        async def different_dimension():
            return BodySnapshot(life_state='alive', dimension='minecraft:the_nether', position=child.args)

        self.body.result = late_result
        self.body.snapshot = different_dimension
        receipt = await self.controller().read_back('wrong_dimension_late')
        self.assertEqual(receipt['status'], 'unknown')
        self.assertEqual(receipt['outcomes'][0]['dimension'], 'minecraft:overworld')
        self.assertEqual(len(self.body.calls), 1)

    def test_preserves_absolute_form_and_rejects_malformed_relative_forms(self):
        self.assertEqual(compile_step({'skill': 'goto', 'at': [1, 81, -3]}, 'absolute_goto').args,
                         {'x': 1, 'y': 81, 'z': -3})
        for bad in [True, '~banana', '~-', '~30000001', '1', 1.5]:
            with self.subTest(bad=bad), self.assertRaisesRegex(ValueError, 'goto requires'):
                compile_step({'skill': 'goto', 'at': [bad, 81, -3]}, 'invalid_goto')
