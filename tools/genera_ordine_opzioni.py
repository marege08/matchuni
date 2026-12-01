"""Rigenera l'ordine delle opzioni Pro dall'ordine delle schede nel database.

Uso: python3 tools/genera_ordine_opzioni.py [--check]
Non legge i valori numerici e non modifica i database.
"""
import argparse
import json
import sqlite3
from pathlib import Path

PUBLIC = Path(__file__).resolve().parents[1] / 'frontend/public'


def genera():
    bases = [PUBLIC / 'almalaurea.sqlite', *sorted((PUBLIC / 'corsi').glob('*.sqlite')),
             *sorted((PUBLIC / 'corsi-magistrali').glob('*.sqlite'))]
    orders = {}
    for path in bases:
        db = sqlite3.connect(path.as_uri() + '?mode=ro', uri=True)
        try:
            rows = db.execute('SELECT indagine, categoria, indicatore FROM dati '
                              'GROUP BY indagine, categoria, indicatore ORDER BY min(rowid)')
            current = {}
            for survey, category, option in rows:
                current.setdefault(f'{survey}\u0001{category}', []).append(option)
            for key, options in current.items():
                orders.setdefault(key, []).append(options)
        finally:
            db.close()
    questions = {}
    for key, lists in orders.items():
        options = list(max(lists, key=len))
        for items in lists:
            for option in items:
                if option not in options:
                    options.append(option)
        questions[key] = options
    return ('// Generato da tools/genera_ordine_opzioni.py: non modificare a mano.\n'
            '// Opzioni di ogni domanda (indagine \\u0001 categoria) nell\'ordine delle schede AlmaLaurea.\n'
            'export const ORDINE_FOGLIO = ' + json.dumps(dict(sorted(questions.items())), ensure_ascii=False, indent=0) + ';\n')


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check', action='store_true')
    args = parser.parse_args()
    output = PUBLIC / 'js/ordine-opzioni.js'
    text = genera()
    if args.check:
        if not output.exists() or output.read_text() != text:
            raise SystemExit('ordine-opzioni.js non aggiornato')
        print('ordine-opzioni.js aggiornato')
    else:
        output.write_text(text)
        print(f'Scritto {output.relative_to(PUBLIC)}')
