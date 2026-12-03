import '../core/dependency-patches.ts';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import {
  experimental26_2VendorRoot,
  installExperimentalMinecraftDataResolution,
  uninstallExperimentalMinecraftDataResolution,
} from '../core/experimental-26.2.ts';

const rootRequire = createRequire(import.meta.url);
const mfRequire = createRequire(rootRequire.resolve('mineflayer'));
const protocol = mfRequire('minecraft-protocol');
const pkgRoot = join(dirname(fileURLToPath(import.meta.url)), '..');

function varint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  do {
    let b = v & 0x7f;
    v >>>= 7;
    if (v) b |= 0x80;
    bytes.push(b);
  } while (v);
  return Buffer.from(bytes);
}

/** Encode an anonymous NBT compound starting directly with TAG_Int_Array(11) "WorldUUID" (168493065 = 0x0A0B0009 trace). */
function beeNbtBytes(): Buffer {
  const name = Buffer.from('WorldUUID', 'utf8'); // length 9 -> 0x00 0x09 after 0x0A 0x0B
  const len = Buffer.alloc(4);
  len.writeInt32BE(2, 0);
  const ints = Buffer.alloc(8);
  ints.writeInt32BE(123456, 0);
  ints.writeInt32BE(-654321, 4);
  const honeyKey = Buffer.from('honey_level', 'utf8');
  const honeyVal = Buffer.alloc(4);
  honeyVal.writeInt32BE(3, 0);
  return Buffer.concat([
    Buffer.from([0x0a]), // TAG_Compound (anonymous root)
    Buffer.from([0x0b]), // TAG_Int_Array -> pairs with 0x0A 0x0B 0x00 0x09 = 168493065 when misaligned
    Buffer.from([0x00, name.length]),
    name,
    len,
    ints,
    Buffer.from([0x03]), // TAG_Int
    Buffer.from([0x00, honeyKey.length]),
    honeyKey,
    honeyVal,
    Buffer.from([0x00]), // TAG_End
  ]);
}

function packetIdFor(mcData: any, name: string): number {
  const entry = Object.entries(mcData.protocol.play.toClient.types.packet[1][0].type[1].mappings)
    .find(([, mapped]) => mapped === name);
  if (!entry) throw new Error(`Missing packet id for ${name}`);
  return Number(entry[0]);
}

function componentIdFor(mcData: any, name: string): number {
  const entry = Object.entries(mcData.protocol.types.SlotComponentType[1].mappings)
    .find(([, mapped]) => mapped === name);
  if (!entry) throw new Error(`Missing SlotComponentType id for ${name}`);
  return Number(entry[0]);
}

function metadataTypeIdFor(mcData: any, name: string): number {
  const mappings = mcData.protocol.types.entityMetadataEntry[1].find((f: any) => f.name === 'type').type[1].mappings;
  const entry = Object.entries(mappings).find(([, mapped]) => mapped === name);
  if (!entry) throw new Error(`Missing metadata type id for ${name}`);
  return Number(entry[0]);
}

describe('SlotComponent.bees TypedEntityData decoding (protocol >= 773)', () => {
  it('decodes 1.21.11 (774) entity_metadata bees occupant without misaligning into 168493065 and preserves canonical mcData', () => {
    const mcData = rootRequire('minecraft-data')('1.21.11');
    const canonicalBees = JSON.stringify(mcData.protocol.types.SlotComponent);

    const entityMetaId = packetIdFor(mcData, 'entity_metadata'); // 97
    const beesComponentId = componentIdFor(mcData, 'bees'); // 75
    const itemStackType = metadataTypeIdFor(mcData, 'item_stack'); // 7
    const beeNestId = mcData.itemsByName.bee_nest.id;
    const beeEntityId = mcData.entitiesByName.bee.id; // 11 (0x0B)
    const rawNbt = beeNbtBytes();

    // Exact wire sequence observed in 1.21.11 crash: 0x0B (varint bee id) followed by 0x0A 0x0B 0x00 0x09 (168493065).
    expect(Buffer.concat([varint(beeEntityId), rawNbt]).readInt32BE(1)).toBe(168493065);

    const slotBytes = Buffer.concat([
      varint(1), // itemCount
      varint(beeNestId),
      varint(1), // addedComponentCount
      varint(0), // removedComponentCount
      varint(beesComponentId),
      varint(1), // bees occupant array count
      varint(beeEntityId), // TypedEntityData EntityType varint prefix
      rawNbt,
      varint(120), // ticksInHive
      varint(600), // minTicksInHive
    ]);
    const packetBytes = Buffer.concat([
      varint(entityMetaId),
      varint(42), // entityId
      Buffer.from([8]), // item stack metadata key
      varint(itemStackType),
      slotBytes,
      Buffer.from([0xff]), // entityMetadataLoop endVal
    ]);

    const parser = protocol.createDeserializer({ state: 'play', isServer: false, version: '1.21.11', noErrorLogging: true });
    const parsed = parser.parsePacketBuffer(packetBytes);
    expect(parsed.metadata.size).toBe(packetBytes.length);
    expect(parsed.data.name).toBe('entity_metadata');
    const slot = parsed.data.params.metadata[0].value;
    expect(slot.itemId).toBe(beeNestId);
    expect(slot.components).toHaveLength(1);
    expect(slot.components[0].type).toBe('bees');
    const occupant = slot.components[0].data.bees[0];
    expect(occupant.type).toBe(beeEntityId);
    expect(occupant.ticksInHive).toBe(120);
    expect(occupant.minTicksInHive).toBe(600);
    expect(occupant.nbtData.value.WorldUUID.value).toEqual([123456, -654321]);
    expect(occupant.nbtData.value.honey_level.value).toBe(3);

    // Must not mutate shared mcData.protocol.types.SlotComponent in place.
    expect(JSON.stringify(mcData.protocol.types.SlotComponent)).toBe(canonicalBees);
  });

  it('round-trips 1.21.11 (774) entity_metadata SlotComponent.bees through serializer and deserializer', () => {
    const mcData = rootRequire('minecraft-data')('1.21.11');
    const serializer = protocol.createSerializer({ state: 'play', isServer: true, version: '1.21.11' });
    const deserializer = protocol.createDeserializer({ state: 'play', isServer: false, version: '1.21.11', noErrorLogging: true });
    const packet = {
      name: 'entity_metadata',
      params: {
        entityId: 7,
        metadata: [{
          key: 8,
          type: 'item_stack',
          value: {
            itemCount: 1,
            itemId: mcData.itemsByName.beehive.id,
            addedComponentCount: 1,
            removedComponentCount: 0,
            components: [{
              type: 'bees',
              data: {
                bees: [{
                  type: mcData.entitiesByName.bee.id,
                  nbtData: { type: 'compound', value: { honey_level: { type: 'int', value: 5 } } },
                  ticksInHive: 240,
                  minTicksInHive: 1200,
                }],
              },
            }],
            removeComponents: [],
          },
        }],
      },
    };
    const encoded = serializer.createPacketBuffer(packet);
    const decoded = deserializer.parsePacketBuffer(encoded);
    expect(decoded.metadata.size).toBe(encoded.length);
    const occupant = decoded.data.params.metadata[0].value.components[0].data.bees[0];
    expect(occupant.type).toBe(mcData.entitiesByName.bee.id);
    expect(occupant.ticksInHive).toBe(240);
    expect(occupant.minTicksInHive).toBe(1200);
    expect(occupant.nbtData.value.honey_level.value).toBe(5);
  });

  it('keeps 1.21.8 (772) legacy bees layout without a leading entity type varint', () => {
    const mcData = rootRequire('minecraft-data')('1.21.8');
    const entityMetaId = packetIdFor(mcData, 'entity_metadata');
    const beesComponentId = componentIdFor(mcData, 'bees');
    const itemStackType = metadataTypeIdFor(mcData, 'item_stack');
    const beeNestId = mcData.itemsByName.bee_nest.id;

    const bytes = Buffer.concat([
      varint(entityMetaId),
      varint(9),
      Buffer.from([8]),
      varint(itemStackType),
      varint(1),
      varint(beeNestId),
      varint(1),
      varint(0),
      varint(beesComponentId),
      varint(1),
      beeNbtBytes(), // no EntityType varint on <= 1.21.8
      varint(50),
      varint(400),
      Buffer.from([0xff]),
    ]);
    const parser = protocol.createDeserializer({ state: 'play', isServer: false, version: '1.21.8', noErrorLogging: true });
    const parsed = parser.parsePacketBuffer(bytes);
    expect(parsed.metadata.size).toBe(bytes.length);
    const occupant = parsed.data.params.metadata[0].value.components[0].data.bees[0];
    expect(occupant.type).toBeUndefined();
    expect(occupant.ticksInHive).toBe(50);
    expect(occupant.minTicksInHive).toBe(400);
    expect(occupant.nbtData.value.WorldUUID.value).toEqual([123456, -654321]);
  });

  it('decodes 26.2 (776) experimental vendor bees SlotComponent with leading entity type varint', () => {
    installExperimentalMinecraftDataResolution();
    try {
      const mcData262 = rootRequire(join(experimental26_2VendorRoot(), 'minecraft-data'))('26.2');
      const nmp262 = rootRequire(join(experimental26_2VendorRoot(), 'minecraft-protocol/src/index.js'));
      const windowItemsId = packetIdFor(mcData262, 'window_items');
      const beesComponentId = componentIdFor(mcData262, 'bees');
      const beeNestId = mcData262.itemsByName.bee_nest.id;
      const beeEntityId = mcData262.entitiesByName.bee.id;

      const bytes = Buffer.concat([
        varint(windowItemsId),
        varint(0), // windowId
        varint(1), // stateId
        varint(1), // items array count = 1
        varint(1), // itemCount
        varint(beeNestId),
        varint(1), // addedComponentCount
        varint(0), // removedComponentCount
        varint(beesComponentId),
        varint(1), // bees count
        varint(beeEntityId),
        beeNbtBytes(),
        varint(80),
        varint(300),
        varint(0), // carriedItem empty
      ]);
      const parser = nmp262.createDeserializer({ state: 'play', isServer: false, version: '26.2', noErrorLogging: true });
      const parsed = parser.parsePacketBuffer(bytes);
      expect(parsed.metadata.size).toBe(bytes.length);
      const occupant = parsed.data.params.items[0].components[0].data.bees[0];
      expect(occupant.type).toBe(beeEntityId);
      expect(occupant.ticksInHive).toBe(80);
      expect(occupant.minTicksInHive).toBe(300);
      expect(occupant.nbtData.value.WorldUUID.value).toEqual([123456, -654321]);
    } finally {
      uninstallExperimentalMinecraftDataResolution();
    }
  });
});
