# In-Situ RS485 Modbus register archive

Register database and source documents for reading In-Situ Inc. instruments over RS485 Modbus RTU.

- `insitu_modbus_registry.xml`: the database. One file holds devices, registers, parameters, units, data-quality codes, common registers, documented errata and the source document for each value.
- `docs/pdf/<family>/`: 30 In-Situ PDFs (manuals, Modbus/SDI-12 reference guides, interface spec, spec sheets).
- `docs/text/<family>/`: `pdftotext -layout` copy of each PDF, for search.
- `tools/validate_registry.py`: checks the XML (address formulas, stride, cross-references, SHA-256 of every PDF) and confirms that each register marked `documented` is printed in a cited PDF. Run `python3 tools/validate_registry.py`.

## Three register schemes

All instruments use the same serial defaults: RTU, 19200 baud, 8 data bits, even parity, 1 stop bit, address 1. They also share the same function code (03, Read Holding Registers), the same unit IDs, the same parameter IDs and the same probe registers at 9000–9209. They differ in where the measurement blocks are.

| Scheme (`protocol`) | Instruments | Where a parameter lives | Block |
|---|---|---|---|
| `plc-interface` | Aqua TROLL 500, 600, 700, 800 | `5451 + (ParameterID − 1) × 7`; read 14 registers at 6984 first (discovery and rescan) | 7 registers |
| `native-fixed` | Level TROLL 400/500/700/700H, BaroTROLL, Rugged TROLL 200, Rugged BaroTROLL, Aqua TROLL 100/200, RDO PRO/PRO-X/Titan | fixed table: 38, 46, 54, 62… (`38 + 8n`) | 8 registers |
| `native-sensor-map` | Aqua TROLL 400 | fixed sensor bases: RDO 1, conductivity 501, level 1001, pH/ORP 1501; parameter = `base + 37 + 8n` | 8 registers |

Not supported over Modbus: the TROLL 9500 (SDI-12 or proprietary RS485), the Rugged TROLL 100 (logging only) and the legacy Level TROLL 300.

## What an Aqua TROLL 500 reader needs to change for other models

1. **Identify the model.** Read register 9001 (Device ID) after wake-up, then pick the device entry from the XML. Use the observed value; some IDs are missing or contradictory in the docs.
2. **Use a different register table.** The `native-fixed` instruments do not have the 5451 map or the 6984 discovery block. Use the device's `<reading register=…>` values.
3. **Detect the block layout.** For the `native-fixed` instruments, In-Situ's docs disagree on whether the Parameter ID is at offset +2 or +4. Value (+0) and units (+3) are the same in both layouts. Follow `block-layouts/detection-rule` once per device.
4. **Handle wake-up and the session timeout.** Send `0x0D` (or any request), wait 1 s, and poll within the end-of-session timeout (register 9203, default 5 s). Wake again if your polling interval is longer.
5. **Check the data quality ID before using a value.** Quality 3, 4 or 7 means the register holds the sentinel value, not a measurement.

## Confidence levels in the XML

- `documented`: printed in a cited PDF (the validator checks this).
- `corrected`: the PDF has a typo; the value was derived from the documented formula or stride. Each correction is listed in `<known-issues>`.
- `inferred`: not printed for that model; taken from a sibling model. Verify on hardware.

## Built with Claude

This archive and the register database were researched and assembled with Claude Code (Anthropic). Values were extracted from In-Situ's published PDFs; check them against your instrument and firmware before production use.
