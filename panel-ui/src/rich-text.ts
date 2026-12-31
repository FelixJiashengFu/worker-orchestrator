import katex from 'katex'
import 'katex/contrib/mhchem'
import hljs from 'highlight.js/lib/core'
import typescript from 'highlight.js/lib/languages/typescript'
import javascript from 'highlight.js/lib/languages/javascript'
import xml from 'highlight.js/lib/languages/xml'
import css from 'highlight.js/lib/languages/css'
import python from 'highlight.js/lib/languages/python'
import rust from 'highlight.js/lib/languages/rust'
import bash from 'highlight.js/lib/languages/bash'
import json from 'highlight.js/lib/languages/json'
import diff from 'highlight.js/lib/languages/diff'
import sql from 'highlight.js/lib/languages/sql'

for (const [name, lang] of Object.entries({typescript, javascript, xml, css, python, rust, bash, json, diff, sql})) {
  hljs.registerLanguage(name,lang)
}

export function formula(source: string, display: boolean) {
  if (!source.trim() || source.length > 4096) return null
  const host = document.createElement(display ? 'div' : 'span')
  try {
    katex.render(source, host, {
      displayMode: display, output: 'mathml', strict: 'error', trust: false, throwOnError: true, maxExpand: 400, maxSize: 8,
    })
    const math = host.querySelector('math')
    if (!math || host.querySelector('[href], [src], annotation-xml')) return null
    host.className = display ? 'desk-math-block' : 'desk-math-inline'
    host.title = source
    host.replaceChildren(math)
    return host
  } catch {
    return null
  }
}

export function highlight(node: HTMLElement, language: string) {
  const code = node.textContent ?? ''
  if (!code || !language || code.length > 24000 || !hljs.getLanguage(language)) return
  try {
    const template = document.createElement('template')
    template.innerHTML = hljs.highlight(code,{language,ignoreIllegals:true}).value
    if (template.content.textContent !== code) return
    for(const tag of template.content.querySelectorAll('*')){
      if (tag.localName !== 'span' || tag.attributes.length !== 1 || !tag.hasAttribute('class')) return
      if (!/^[a-z0-9_ -]+$/i.test(tag.className)) return
    }
    node.replaceChildren(template.content)
  } catch {
    // Plain source is still available when an unsupported grammar fails.
  }
}
