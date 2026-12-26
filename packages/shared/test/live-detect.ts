import { detectAllTargets } from '../src/targets/detect.ts';

const targets = await detectAllTargets();
for (const t of targets) {
  console.log(`${t.descriptor.displayName}`);
  console.log(`  exe   = ${t.exePath ?? '(未找到)'}`);
  console.log(`  dir   = ${t.installDir ?? '-'}`);
  console.log(`  ver   = ${t.version ?? '-'}`);
  console.log(`  src   = ${t.matchedSource ?? '-'}`);
}
