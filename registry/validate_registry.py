#!/usr/bin/env python3
"""Consistency checks for insitu_modbus_registry.xml.

Run from the project root:  python3 tools/validate_registry.py
Exit code 0 = all checks pass.
"""
import hashlib
import os
import re
import sys
import xml.etree.ElementTree as ET

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
XML = os.path.join(ROOT, "insitu_modbus_registry.xml")
AT400_BASES = {"RDO": 1, "Conductivity": 501, "Level": 1001, "pH/ORP": 1501}

errors, warnings = [], []
tree = ET.parse(XML).getroot()

params = {int(p.get("id")): p for p in tree.iter("parameter")}
units = {int(u.get("id")) for u in tree.iter("unit")}
docs = {d.get("id"): d for d in tree.iter("document")}

# documents: file exists, hash matches, extracted text exists
doc_text = {}
for did, d in docs.items():
    pdf = os.path.join(ROOT, d.get("path"))
    txt = os.path.join(ROOT, d.get("text-path"))
    if not os.path.isfile(pdf):
        errors.append(f"document {did}: missing {d.get('path')}")
        continue
    if hashlib.sha256(open(pdf, "rb").read()).hexdigest() != d.get("sha256"):
        errors.append(f"document {did}: sha256 mismatch")
    if os.path.isfile(txt):
        doc_text[did] = open(txt, encoding="utf-8", errors="ignore").read()
    else:
        warnings.append(f"document {did}: no extracted text at {d.get('text-path')}")

# parameters: PLC register formula
for pid, p in params.items():
    if int(p.get("plc-register")) != (pid - 1) * 7 + 5451:
        errors.append(f"parameter {pid}: plc-register breaks formula")
    du = p.get("default-unit")
    if du and int(du) not in units:
        errors.append(f"parameter {pid}: unknown default unit {du}")

counts = {"documented": 0, "corrected": 0, "inferred": 0}
for dev in tree.iter("device"):
    did, proto = dev.get("id"), dev.get("protocol")
    for ref in (dev.get("docs") or "").split():
        if ref not in docs:
            errors.append(f"device {did}: unknown doc ref {ref}")
    for r in dev.iter("reading"):
        pid, reg, addr = int(r.get("parameter-id")), int(r.get("register")), int(r.get("address"))
        conf = r.get("confidence")
        counts[conf] = counts.get(conf, 0) + 1
        tag = f"{did} id={pid} reg={reg}"
        if pid not in params:
            errors.append(f"{tag}: unknown parameter id")
        if addr != reg - 1:
            errors.append(f"{tag}: address != register-1")
        du = r.get("default-unit")
        if du and int(du) not in units:
            errors.append(f"{tag}: unknown unit {du}")
        if proto == "plc-interface" and reg != (pid - 1) * 7 + 5451:
            errors.append(f"{tag}: breaks PLC formula")
        if proto == "native-fixed" and (reg - 38) % 8:
            errors.append(f"{tag}: breaks 38 + 8n stride")
        if proto == "native-sensor-map":
            base = AT400_BASES.get(r.get("sensor"))
            if base is None or (reg - base - 37) % 8:
                errors.append(f"{tag}: breaks sensor base + 37 + 8n")
        # source check: a 'documented' register must be printed in a cited document
        if conf == "documented":
            texts = [doc_text.get(x, "") for x in (dev.get("docs") or "").split()]
            pats = [rf"\b0*{reg}\b", rf"\b4{reg:04d}\b"]
            if proto == "plc-interface":
                pats.append(r"\b5451\b")  # register derived from the documented formula
            if not any(re.search(p, t) for t in texts for p in pats):
                errors.append(f"{tag}: marked documented but register not found in cited docs")

for w in warnings:
    print("WARN ", w)
for e in errors:
    print("ERROR", e)
print(f"devices={len(list(tree.iter('device')))} readings={sum(counts.values())} "
      f"({', '.join(f'{k}={v}' for k, v in counts.items())}) parameters={len(params)} units={len(units)} documents={len(docs)}")
print("OK" if not errors else f"FAILED ({len(errors)} errors)")
sys.exit(1 if errors else 0)
