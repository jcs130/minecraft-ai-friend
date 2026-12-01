# Agent MC World — canonical engine-only distribution

Minecraft execution plugin authored and maintained by jcs130.
Source: https://github.com/jcs130/minecraft-ai-friend, package `agent-mc-world`.

`source.json` pins the engine-only archive of the public
[preview.203 GitHub release](https://github.com/jcs130/minecraft-ai-friend/releases/tag/agent-mc-world-v0.5.7-rc.160-preview.203).
The companion npm lock installs that local file. The installer checks the archive,
build and type receipts, entry shims and files listed by the receipts. For source
rebuilds, `build.py` exports the pinned commit and calls the core's
`pnpm build:engine`. The rebuilt archive must match the release pin to pass
installation.

The public SDK/MCP expose the Mineflayer body, validated actions, facts, events,
execution receipts, tactics, game memory and cancellation. The caller owns
personality, general memory, planning models and the decision loop. The Python
integration explicitly selects Minecraft 1.21.1 and requires configuration and
connection. The canonical SDK retains its version-auto default. No framework is
imported and no service is discovered. Viewer assets are a separate optional input.

The optional permission extension uses `agent_mc:break_acl`; its server endpoint
must implement the same protocol. Existing server protection still applies.
The legacy permission channel and realm-marker filenames remain readable; the
old independent marker is reused unchanged. Optional migration helpers are normal
canonical exports, never invoked during installation. Remote play does not open
local saves. Keep prior private data directories when explicitly upgrading.

The supplied MIT license notices remain in LICENSE. Third-party public declaration
licenses remain under dist/types/native. They do not identify another framework
as this Minecraft plugin's author or runtime dependency.
