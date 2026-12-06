# Folkways worksites on the legacy Harness runtime

The main package handles worksite facts while retaining commission memory. The legacy runtime predates that memory contract. Its narrow overlay adds the same bounded worksite observations to the installed service without replacing the main package.

Apply [folkways-legacy-worksites.patch](folkways-legacy-worksites.patch) to a staged copy of the legacy source. Its path relative to the source root is `agent_mc_harness/villager_service.py`.

| File state | SHA-256 |
| --- | --- |
| Original legacy source, CRLF | `f4eb237dc98f09f9b9440eebb0da015f5c76b9f80444155a5682a2ff9b1ce948` |
| Same source with LF | `48c65288016408a032cc76161f8353848a8039d1685ad97694886af099093dab` |
| Patched legacy candidate, LF | `d6390922e1421b8dbbf04a71a5b39bfbe1c7df852f210765303349a7203e062e` |

Verify the original digest and normalize only CRLF to LF in the staged file. Check the normalized digest, run `git -c core.autocrlf=false apply --check /path/to/folkways-legacy-worksites.patch` from the staged source root and then apply the same patch with that configuration. Verify the candidate digest before using the patched file. These steps reproduced the exact frozen service in isolation. The bridge’s optional worksite fields keep older observations compatible.

The [camp facility inventory](../../../paper/integrations/folkways/camp-public-facilities.json) lists the 19 exact public interactable blocks from the separate hotfix. It is a review manifest. WorldGuard policy and terrain remain in server-managed files.
