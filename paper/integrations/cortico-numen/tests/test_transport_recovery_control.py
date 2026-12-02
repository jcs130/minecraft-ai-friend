import asyncio
from pathlib import Path
import sys
from tempfile import TemporaryDirectory
from types import SimpleNamespace
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "bridge"))
from recovery import Control


class AttachedBody:
    def __init__(self):
        self.port = SimpleNamespace(transport_recovering=True, lost=False, closing=False)
        self.destroyed = asyncio.Event()

    def health(self):
        return SimpleNamespace(connected=not self.port.lost)

    async def destroy(self):
        self.port.closing = True
        self.destroyed.set()


class TransportControlTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        directory = TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.maintenance = Path(directory.name) / "maintenance"
        self.body = AttachedBody()
        self.emitted = asyncio.Queue()
        self.controller = Control(
            self.body, {"bodyId": "synthetic-numen", "name": "QaNumen", "maintenanceFile": str(self.maintenance)},
            None, set(), self.emitted.put_nowait)
        self.controller.attached = True

    async def test_waits_in_place_and_reports_the_same_body_ready_again(self):
        self.assertEqual(self.controller.state(), "transport_recovering")
        loop = asyncio.create_task(self.controller.run())
        try:
            observed = await asyncio.wait_for(self.emitted.get(), 1)
            self.assertEqual(observed["control"], "transport_recovering")
            self.assertIsNone(observed["snapshot"])
            self.body.port.transport_recovering = False
            ready = await asyncio.wait_for(self.emitted.get(), 1)
            self.assertEqual(ready["control"], "ready")
            self.assertEqual(ready["body"], observed["body"])
            self.assertTrue(self.controller.attached)
            self.assertFalse(self.body.destroyed.is_set())
        finally:
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)

    async def test_maintenance_still_closes_the_current_repairing_body(self):
        self.assertEqual(self.controller.state(), "transport_recovering")
        loop = asyncio.create_task(self.controller.run())
        try:
            self.assertEqual((await asyncio.wait_for(self.emitted.get(), 1))["control"], "transport_recovering")
            self.maintenance.touch()
            self.assertEqual(self.controller.state(), "maintenance")
            self.assertEqual((await asyncio.wait_for(self.emitted.get(), 1))["control"], "maintenance")
            await asyncio.wait_for(self.body.destroyed.wait(), 1)
            self.assertFalse(self.controller.attached)
        finally:
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)
