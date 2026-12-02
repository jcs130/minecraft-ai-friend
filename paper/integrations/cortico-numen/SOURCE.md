# Source and deployment

This directory records the existing `cortico-world-numen` extension and its regression tests in the server repository. It does not install another controller or change the original Numen identity. Cortico remains responsible for the character's decisions and memory; the extension supplies native body tools.

The imported source is the complete tracked 0.2.10 candidate at local extension commit `f6ec41e`. Its 0.2.9 production baseline was `a749e32`. The changes from that baseline are current exam proof reads, original-request survey recovery, canonical dungeon failure reasons, and a bounded review interval after repeated failed runs. Deployment examples contain placeholders; real seats, journals and credentials remain private.

From the repository root, install `packages/agent-harness-py[dev,numen]`, then run:

```sh
python -m unittest discover -s paper/integrations/cortico-numen/tests -v
cd paper/integrations/cortico-numen
npm pack --ignore-scripts
```

The release archive excludes tests and this provenance file. Validate the exact packed files before switching the extension directory. Before a production switch, drain the current controller and resolve its original in-flight IDs. Do not restore an old world, action journal or character memory to roll back code.
