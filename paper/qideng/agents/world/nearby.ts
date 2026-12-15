import { uuid, type Scene, type Row } from './seat.ts';

/** Trust only the receipt from the current listener's authenticated channel.
 * Text and the visible name are never a substitute for either UUID. */
export function directed(s:Scene,e:Row,now:number) {
  if(s.facts.nearbyChat!==true||s.facts.alive!==true||e.type!=='nearby_chat'||e.scope!=='nearby'
    ||e.cancelled!==false||e.addressed!==true||e.listenerUuid!==s.bodyUuid
    ||e.worldKey!==s.worldKey||e.worldUuid!==s.worldUuid||!uuid(e.speakerUuid)||e.speakerUuid===s.bodyUuid
    ||!uuid(e.messageId)||(e.replyTo!==undefined&&!uuid(e.replyTo))
    ||!Number.isSafeInteger(e.seq)||Number(e.seq)<1||Number(e.seq)>=s.sequence
    ||!Number.isSafeInteger(e.occurredAt)||!Number.isSafeInteger(e.expiresAt)
    ||Number(e.occurredAt)>s.sampledAt||Number(e.occurredAt)>now+250
    ||Number(e.expiresAt)-Number(e.occurredAt)>30000||Number(e.expiresAt)<=now
    ||!Number.isSafeInteger(e.depth)||Number(e.depth)<0||Number(e.depth)>2
    ||(e.speakerKind!=='player'&&e.speakerKind!=='hosted_player')
    ||(e.speakerKind==='player'&&e.depth!==0)
    ||(Number(e.depth)>0)!==(e.replyTo!==undefined)
    ||typeof e.speakerName!=='string'||!/^[A-Za-z0-9_]{1,16}$/.test(e.speakerName)
    ||typeof e.text!=='string'||e.text.trim().length===0||[...e.text].length>160
    ||/[\p{Cc}\p{Cf}§]/u.test(e.text)||/^[!！/／]/u.test(e.text.trim()))return;
  const position=Array.isArray(e.position)&&e.position.length===3&&e.position.every(Number.isFinite)?
    e.position:undefined;
  return {text:e.text,senderKey:'player/'+e.speakerUuid,
    meta:{messageId:e.messageId,speakerUuid:e.speakerUuid,speakerName:e.speakerName,
      speakerKind:e.speakerKind,listenerUuid:s.bodyUuid,worldKey:s.worldKey,worldUuid:s.worldUuid,
      scope:'nearby',occurredAt:e.occurredAt,expiresAt:e.expiresAt,replyTo:e.replyTo,
      depth:e.depth,position,canWake:Number(e.depth)<2}};
}
