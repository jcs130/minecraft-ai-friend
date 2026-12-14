"""Reattach the same Numen body only after its native seat is vacant."""
from __future__ import annotations

import asyncio
from pathlib import Path

from fenced_walk import CorticoHostedPort as HostedMcpPort

TRANSPORT_RECOVERING = "transport_recovering"


class Control:
    def __init__(self, body, config, journal, dispatching, emit):
        self.body = body
        self.config = config
        self.journal = journal
        self.dispatching = dispatching
        self.emit = emit
        self.maintenance = Path(config["maintenanceFile"]) if config.get("maintenanceFile") else None
        if self.maintenance is not None and not self.maintenance.is_absolute():
            raise ValueError("maintenance_file_must_be_absolute")
        self.attached = False
        self.last_status = None
        self.native_wait = None

    def paused(self):
        return self.maintenance is not None and self.maintenance.exists()

    def state(self):
        if self.paused():
            return "maintenance"
        if self.attached and self.body.port.transport_recovering and not self.body.port.lost:
            return TRANSPORT_RECOVERING
        return "ready" if self.attached and self.body.health().connected else self.native_wait or "recovering"

    def publish(self, state, snapshot=None):
        if state == self.last_status:
            return
        self.last_status = state
        self.emit({"control": state, "body": self.config["bodyId"], "name": self.config["name"], "snapshot": snapshot})

    async def run(self, *, on_attached=None):
        backoff = 1
        while True:
            state = self.state()
            if state == "ready":
                backoff = 1
                if self.last_status == TRANSPORT_RECOVERING:
                    self.publish(state)
                await asyncio.sleep(2)
                continue
            self.publish(state)
            if state == TRANSPORT_RECOVERING:
                # The original port is proving the same fence. Leave it and
                # its existing request journal in place until that attempt ends.
                await asyncio.sleep(.25)
                continue
            if self.dispatching:
                await asyncio.sleep(1)
                continue
            if self.attached:
                self.attached = False
                await self.body.destroy()
            elif not self.body.port.closing:
                await self.body.port.close()
            if state == "maintenance":
                await asyncio.sleep(2)
                continue
            candidate = HostedMcpPort(self.config, action_journal=self.journal)
            # Ownership is read through a fresh session. A refused or busy
            # seat is never forcibly taken; attach applies its own fence.
            try:
                await candidate.wait_previous_release(never_attached=True)
            except asyncio.CancelledError:
                await candidate.close()
                raise
            except Exception:
                self.native_wait = None
                await candidate.close()
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 20)
                continue
            if self.paused():
                await candidate.close()
                continue
            self.body.port = candidate
            try:
                async with asyncio.timeout(22):
                    await self.body.spawn()
                    snapshot = await self.body.snapshot()
                    if not self.body.health().connected or snapshot.position is None:
                        raise RuntimeError("live_body_not_confirmed")
                    public = self.body.public_snapshot(snapshot)
            except asyncio.CancelledError:
                await self.body.destroy()
                raise
            except Exception as error:
                self.native_wait = str(error) if str(error) in {
                    "receipt_recovery_pending", "receipt_recovery_unavailable"} else None
                await self.body.destroy()
                await asyncio.sleep(backoff)
                backoff = min(backoff * 2, 20)
                continue
            if self.paused():
                await self.body.destroy()
                self.publish("maintenance")
                continue
            self.attached = True
            self.native_wait = None
            if on_attached is not None:
                await on_attached()
            if self.state() == "ready":
                self.publish("ready", public)
