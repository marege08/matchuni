"""Genera la mappa corso -> gruppo MUR per classificare anche i nuovi Clash.

Legge soltanto i metadati dei database pubblicati; non modifica dati o video.
Uso: python3 tools/genera_gruppi_corso.py [--check]
"""
import argparse
import json
import sqlite3
from pathlib import Path

PUBLIC = Path(__file__).resolve().parents[1] / 'frontend/public'


def genera():
    gruppi = {}
    for folder in ('corsi', 'corsi-magistrali'):
        for path in sorted((PUBLIC / folder).glob('*.sqlite')):
            db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
            try:
                rows = db.execute("SELECT DISTINCT corso, gruppo FROM dati WHERE gruppo IS NOT NULL AND gruppo != ''")
                for corso, gruppo in rows:
                    ateneo = gruppi.setdefault(path.stem, {})
                    if corso in ateneo and ateneo[corso] != str(gruppo):
                        raise ValueError(f'Gruppi diversi per {path.stem}/{corso}')
                    ateneo[corso] = str(gruppo)
            finally:
                db.close()
    return ('// Generato da tools/genera_gruppi_corso.py: metadati ufficiali dei corsi.\n'
            'export const GRUPPI_CORSO = ' + json.dumps(gruppi, ensure_ascii=False, sort_keys=True, separators=(',', ':')) + ';\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    output = PUBLIC / 'js/gruppi-corso.js'
    text = genera()
    if args.check:
        if not output.exists() or output.read_text() != text:
            raise SystemExit('gruppi-corso.js non aggiornato')
        print('gruppi-corso.js aggiornato')
    else:
        output.write_text(text)
        print(f'Scritto {output.relative_to(PUBLIC)}')
