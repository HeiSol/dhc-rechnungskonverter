"""Kompiliert ein ISO-Schematron (queryBinding xslt2) in ein XSLT-2.0-Stylesheet.

Wird nur von Entwicklern benötigt, um die mitgelieferten XRechnung-Regeln
(KoSIT, Apache-2.0) neu zu übersetzen. Die Anwendung selbst nutzt das bereits
kompilierte Ergebnis in resources/xrechnung/.

Unterstützt: schema/ns/pattern/rule/let/assert/report/name/value-of/include,
xsl:function und weitere xsl:-Elemente auf Schema-Ebene.
Semantik: Pro Pattern wird jeder Knoten nur von der ersten passenden Regel geprüft.

Aufruf: python tools/compile_schematron.py eingabe.sch ausgabe.xsl
"""
import copy
import os
import sys

from lxml import etree

SCH = "http://purl.oclc.org/dsdl/schematron"
XSL = "http://www.w3.org/1999/XSL/Transform"
S = "{%s}" % SCH
X = "{%s}" % XSL


def resolve_includes(el, base):
    for inc in list(el.iter(S + "include")):
        path = os.path.join(os.path.dirname(base), inc.get("href"))
        sub = etree.parse(path).getroot()
        resolve_includes(sub, path)
        inc.getparent().replace(inc, sub)


def message(parent_xsl, assert_el):
    """Überträgt den Meldungstext inkl. <name/> und <value-of/>."""
    if assert_el.text:
        t = etree.SubElement(parent_xsl, X + "text")
        t.text = assert_el.text
    for child in assert_el:
        if child.tag == S + "name":
            v = etree.SubElement(parent_xsl, X + "value-of")
            v.set("select", "name(%s)" % child.get("path", "."))
        elif child.tag == S + "value-of":
            v = etree.SubElement(parent_xsl, X + "value-of")
            v.set("select", child.get("select"))
        if child.tail:
            t = etree.SubElement(parent_xsl, X + "text")
            t.text = child.tail


def compile_schema(src, dst):
    tree = etree.parse(src)
    root = tree.getroot()
    resolve_includes(root, src)

    nsmap = {"xsl": XSL, "xs": "http://www.w3.org/2001/XMLSchema"}
    for ns in root.iter(S + "ns"):
        nsmap[ns.get("prefix")] = ns.get("uri")
    for k, v in (root.nsmap or {}).items():
        if k and k not in nsmap and v not in (SCH,):
            nsmap[k] = v

    out = etree.Element(X + "stylesheet", nsmap=nsmap)
    out.set("version", "2.0")
    out.set("exclude-result-prefixes", " ".join(p for p in nsmap if p != "xsl"))
    etree.SubElement(out, X + "output").attrib.update({"method": "xml", "indent": "yes"})

    # xsl:* Elemente auf Schema-Ebene (Funktionen etc.) übernehmen
    for child in root:
        if isinstance(child.tag, str) and child.tag.startswith(X):
            out.append(copy.deepcopy(child))

    # Globale Variablen: let auf Schema- und Pattern-Ebene
    for let in root.findall(S + "let") + root.findall(S + "pattern/" + S + "let"):
        v = etree.SubElement(out, X + "variable")
        v.set("name", let.get("name"))
        v.set("select", let.get("value"))

    patterns = root.findall(S + "pattern")
    main = etree.SubElement(out, X + "template")
    main.set("match", "/")
    res = etree.SubElement(main, "result")
    for i, _p in enumerate(patterns):
        at = etree.SubElement(res, X + "apply-templates")
        at.set("select", ".")
        at.set("mode", "p%d" % i)

    for i, pat in enumerate(patterns):
        mode = "p%d" % i
        rules = pat.findall(S + "rule")
        for j, rule in enumerate(rules):
            tpl = etree.SubElement(out, X + "template")
            tpl.set("match", rule.get("context"))
            tpl.set("mode", mode)
            tpl.set("priority", str(1000 - j))
            for el in rule:
                if not isinstance(el.tag, str):
                    continue
                if el.tag == S + "let":
                    v = etree.SubElement(tpl, X + "variable")
                    v.set("name", el.get("name"))
                    v.set("select", el.get("value"))
                elif el.tag in (S + "assert", S + "report"):
                    test = el.get("test")
                    cond = "not(%s)" % test if el.tag == S + "assert" else "(%s)" % test
                    iff = etree.SubElement(tpl, X + "if")
                    iff.set("test", cond)
                    f = etree.SubElement(iff, "failed")
                    for attr in ("id", "flag"):
                        a = etree.SubElement(f, X + "attribute")
                        a.set("name", attr)
                        a.set("select", "'%s'" % (el.get(attr) or ""))
                    loc = etree.SubElement(f, X + "attribute")
                    loc.set("name", "location")
                    loc.set("select", "path()")
                    message(f, el)
            nxt = etree.SubElement(tpl, X + "apply-templates")
            nxt.set("select", "@*|*")
            nxt.set("mode", mode)
        default = etree.SubElement(out, X + "template")
        default.set("match", "@*|node()")
        default.set("mode", mode)
        default.set("priority", "-10")
        d = etree.SubElement(default, X + "apply-templates")
        d.set("select", "@*|*")
        d.set("mode", mode)

    etree.ElementTree(out).write(dst, xml_declaration=True, encoding="UTF-8", pretty_print=True)


if __name__ == "__main__":
    compile_schema(sys.argv[1], sys.argv[2])
    print("geschrieben:", sys.argv[2])
