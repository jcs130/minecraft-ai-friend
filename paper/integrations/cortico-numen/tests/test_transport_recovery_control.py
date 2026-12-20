import asyncio
import json
from unittest.mock import AsyncMock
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

    def prepare_backup(self):
        self.body.port = SimpleNamespace(
            attached=True, transport_recovering=False, lost=False, closing=False,
            boot="original", epoch=3, owned_epoch=3, lease_mode="harness",
            body="synthetic-numen", _heartbeat_once=AsyncMock())
        self.maintenance.write_text("cold-backup:" + "a" * 32, encoding="ascii")
        return self.maintenance.with_name("maintenance.lease-" + "a" * 32)

    async def test_cold_backup_retains_fence_but_blocks_actions_then_recovers(self):
        proof = self.prepare_backup()
        original = self.body.port
        loop = asyncio.create_task(self.controller.run())
        try:
            frame = await asyncio.wait_for(self.emitted.get(), 2)
            self.assertEqual(frame["control"], "maintenance")
            self.assertEqual(self.controller.state(), "maintenance")
            data = json.loads(proof.read_text())
            self.assertEqual((data["operation"], data["epoch"], data["roleUuid"]),
                             ("cold-backup:" + "a" * 32, 3, original.body))
            self.assertTrue(data["idle"])
            original._heartbeat_once.assert_awaited_once()
            self.assertFalse(self.body.destroyed.is_set())
            self.maintenance.unlink()
            ready = await asyncio.wait_for(self.emitted.get(), 3)
            self.assertEqual(ready["control"], "ready")
            self.assertIs(self.body.port, original)
        finally:
            loop.cancel()
            await asyncio.gather(loop, return_exceptions=True)

    async def test_lost_or_changed_original_never_acknowledges(self):
        for field, value in [("attached", False), ("body", "other"), ("lost", True),
                             ("closing", True), ("transport_recovering", True),
                             ("lease_mode", "paused"), ("epoch", 9)]:
            proof = self.prepare_backup()
            setattr(self.body.port, field, value)
            self.assertFalse(await self.controller.retain_backup_lease())
            self.assertFalse(proof.exists())
        for field in ("boot", "epoch"):
            proof = self.prepare_backup()
            self.body.port._heartbeat_once.side_effect = lambda: setattr(self.body.port, field, 456)
            self.assertFalse(await self.controller.retain_backup_lease())
            self.assertFalse(proof.exists())
        proof = self.prepare_backup()
        self.body.port._heartbeat_once.side_effect = RuntimeError("lease lost")
        self.assertFalse(await self.controller.retain_backup_lease())
        self.assertFalse(proof.exists())

    async def test_busy_or_replaced_marker_has_no_receipt(self):
        proof = self.prepare_backup()
        self.controller.dispatching.add("old")
        self.assertTrue(await self.controller.retain_backup_lease())
        self.controller.dispatching.clear()
        self.controller.skills_busy = lambda: True
        self.assertTrue(await self.controller.retain_backup_lease())
        self.body.port._heartbeat_once.assert_not_awaited()
        self.controller.skills_busy = lambda: False
        self.body.port._heartbeat_once.side_effect = lambda: self.maintenance.write_text("manual")
        await self.controller.retain_backup_lease()
        self.assertFalse(proof.exists())
        self.assertFalse(await self.controller.retain_backup_lease())
        self.assertEqual(self.controller.state(), "maintenance")
