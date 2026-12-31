import { readFileSync, writeFileSync } from 'node:fs'

const base = new URL('../node_modules/@xterm/xterm/',import.meta.url)
const dest = new URL('../../server/panel-assets/',import.meta.url)
for(const [file,target] of [
  ['lib/xterm.js','xterm.js'],['css/xterm.css','xterm.css'],['LICENSE','xterm-LICENSE.txt']
]) {
  const text = readFileSync(new URL(file,base),'utf8')
    .replace(/^\/\/# sourceMappingURL=.*$/gm,'').replace(/[ \t]+$/gm,'').trimEnd()
  writeFileSync(new URL(target,dest),text+'\n')
}
