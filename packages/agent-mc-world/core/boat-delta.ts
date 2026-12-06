import type { Bot } from 'mineflayer';
import type { Vec3 } from 'vec3';

// While driving, the rider projects outgoing absolute vehicle_move coordinates
// into the local entity for rendering. Relative entity packets use a separate
// server tracking baseline, which survives the end of a drive and dismount.
const trackers = new WeakMap<Bot, WeakMap<object,Vec3>>();
export function trackBoatDeltaBase(bot: Bot, hull: {position:Vec3}): void {
  const client=bot._client;
  if (!client?.prependListener) return;
  let bases=trackers.get(bot);
  if (!bases) {
    const positions=new WeakMap<object,Vec3>();
    trackers.set(bot,positions);
    bases=positions;
    type Packet={entityId:number};
    const before=({entityId}:Packet) => {
      const entity=bot.entities?.[entityId], previous=entity && positions.get(entity);
      if (entity && previous) entity.position.set(previous.x,previous.y,previous.z);
    };
    const after=({entityId}:Packet) => {
      const entity=bot.entities?.[entityId];
      if (entity && positions.has(entity)) positions.set(entity,entity.position.clone());
    };
    // Let Mineflayer handle its version's delta scale, rotations and entityMoved.
    // Absolute entity sync resets this codec. A driver-only vehicle correction
    // changes the predicted pose but is not a relative-entity baseline packet.
    const relative=['rel_entity_move','entity_move_look'] as const;
    const absolute=['entity_teleport','sync_entity_position'] as const;
    for (const name of relative) client.prependListener(name,before);
    for (const name of [...relative,...absolute]) client.on(name,after);
    bot.once('end',()=>{
      for (const name of relative) client.removeListener(name,before);
      for (const name of [...relative,...absolute]) client.removeListener(name,after);
      trackers.delete(bot);
    });
  }
  if (!bases.has(hull)) bases.set(hull,hull.position.clone());
}
