# Reuse an existing routine

Use the installed body's `mc_script` only if it is advertised. Filter by category first with `routine:{op:"list",category:"work"|"travel"|"water"|"mounts"|"animals"|"building"}` (or omit `category` when unsure), select one relevant ID, then read `routine:{op:"read",id}` for its actual parameters, prerequisites and result fields. Explicit execution uses `routine:{op:"run",id},params`. These are operations on the same body, not separate bots.

- Work (`category:"work"`): `craft_to_stock`, `farm_harvest`, `gather_logs`, `deposit_surplus`, `restock`. Confirm inventory, cursor and world changes; a completed program can still have remaining work.
- Water & Travel (`category:"water"` / `"travel"`): `boat_trip`, `swim_to`, `swim_route`, `navigate_route`, `flight_route`, `portal_route`. Flight requires actual server permission; swimming needs observed water, oxygen and a usable exit.
- Mounts & Animals (`category:"mounts"` / `"animals"`): `tame_pet`, `breed_pair`, `tame_and_saddle_mount`, `ride_route`. Select current-connection `entityId`s (`breed_pair` requires two distinct IDs) and verify world state; see `references/animals-and-mounts.md` or `mc_script api:"mobility"` / `api:"animals"`.
- Building (`category:"building"`): `install_ladder_shaft`, `bamboo_scaffold_tower`.

Keep `goalCompleted`, `outcome`, `remaining` and the original execution ID distinct. Do not replay an unknown transfer, interrupted harvest or failed route automatically. Read only the selected routine or native API topic (`mc_script api:"index"`) instead of the whole library.

The installed SDK includes `docs/work-routines.md`, `docs/movement-routines.md` and `docs/advanced-mobility.md` for deeper study. This standalone Skill has no runtime dependency on those external files; current routine schemas and help remain discoverable from the actual body.
