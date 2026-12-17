import { readFile } from 'node:fs/promises';
import { startGameplayRecording, startProfiledGameplayRecording, type ProfiledRecordingConfig, type GameplayRecordingConfig } from './recording.ts';
export async function runGameplayRecorder(configPath:string) {
  const config=JSON.parse(await readFile(configPath,'utf8')) as GameplayRecordingConfig|ProfiledRecordingConfig;
  const recorder='profiles' in config?await startProfiledGameplayRecording(config):await startGameplayRecording(config);
  console.log(JSON.stringify(recorder.status()));
  let stopping=false;
  const stop=()=>{if(stopping)return;stopping=true;void recorder.stop().then(()=>process.exit(0)).catch(()=>process.exit(1));};
  process.once('SIGTERM',stop);process.once('SIGINT',stop);
  return recorder;
}
