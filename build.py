# -*- coding: utf-8 -*-
"""把 src/ 下的 css / core.js / app.js 内联进 template.html，生成 index.html（GitHub Pages 直接发布）"""
import os, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = os.path.join(HERE, 'src')
OUT = os.path.join(HERE, 'index.html')

def read(name):
    with open(os.path.join(SRC, name), encoding='utf-8') as f:
        return f.read()

def main():
    html = read('template.html')
    css = read('app.css')
    core = read('core.js')
    app = read('app.js')
    for token in ('/*__CSS__*/', '/*__CORE__*/', '/*__APP__*/'):
        if token not in html:
            print('missing token', token); sys.exit(1)
    html = html.replace('/*__CSS__*/', css)
    html = html.replace('/*__CORE__*/', core)
    html = html.replace('/*__APP__*/', app)
    with open(OUT, 'w', encoding='utf-8', newline='\n') as f:
        f.write(html)
    print('built', OUT, len(html), 'chars')

if __name__ == '__main__':
    main()
