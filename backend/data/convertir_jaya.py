# Convertit la liste Excel de Jaya Machine en catalogue d'import (JSON pour la démo, CSV pour l'écran d'import).
import json, re, sys, csv, openpyxl
src, out_json, out_csv, out_rapport = sys.argv[1:5]
COEF, TVA = 1.30, 20
ws = openpyxl.load_workbook(src, data_only=True).worksheets[0]
lignes = [r for r in ws.iter_rows(min_row=5, values_only=True) if isinstance(r[0], int)]

def famille(d):
    x = d.lower()
    if re.search(r'joint|seal|gasket', x): return 'Joints et étanchéité'
    if re.search(r'filtre|filter', x): return 'Filtration'
    if re.search(r'coolant|refroid|glace|frein', x): return 'Liquides (refroidissement, frein)'
    if re.search(r'huil|oil|graisse|atf', x): return 'Huiles et graisses'
    if re.search(r'nettoy|rinçage', x): return 'Nettoyants et entretien'
    if re.search(r'godet|dent', x): return "Pièces d'usure (godets)"
    return 'Moteur et refroidissement'

MARQUES = [('baldwin', 'Baldwin'), ('vistony', 'Vistony'), ('mannol', 'Mannol'), ('ksp', 'KSP'), ('bovofil', 'Bovofil'), ('itr', 'ITR'), ('khp', 'KHP'), ('ctp', 'CTP')]
def marque(d):
    for k, v in MARQUES:
        if re.search(r'\b' + k + r'\b', d.lower()): return v
    return None

def constructeur(ref):   # format de référence d'origine engins
    r = ref.upper().replace(' ', '')
    if re.match(r'^(32[/-]|320-|991/|904[/-]|20/|531-)', r): return 'JCB'
    if re.match(r'^(1R-?\d{4}|6I\d{4}|7W\d{4}|7Y\d{4}|8T\d{4}|\d{3}-\d{4}$)', r): return 'Caterpillar'
    return None

articles, a_completer = {}, []
for n, q, des, ref, pa, _ in lignes:
    des = re.sub(r'\s+', ' ', str(des)).strip()
    ref = str(ref).strip()
    sans_ref = ref.lower().startswith('non indiqu')
    prix_ok = isinstance(pa, (int, float))
    if sans_ref: ref = f'JY-{n:04d}'
    cle = re.sub(r'[\s\-./_]', '', ref).upper()
    pa_ttc = float(pa) if prix_ok else 0.0
    if cle in articles:   # même référence deux fois : quantités cumulées, prix connu conservé
        a = articles[cle]; a['stock'] += q
        if not a['prix_achat_ttc'] and pa_ttc: a['prix_achat_ttc'] = pa_ttc
        a['lignes'].append(n)
        continue
    alts = [p.strip() for p in re.split(r'/', ref) if p.strip()] if re.search(r'[A-Z0-9]{4,}/[A-Z0-9]{4,}', ref.upper()) else []
    m = re.search(r'\((?:\w+\s)?(\w*\d\w*)\)', des)
    oem = []
    for p in ([ref] if not alts else alts) + ([m.group(1)] if m and not m.group(1).startswith('1L') else []):
        c = constructeur(p)
        if c or (alts and p != ref): oem.append({'reference': p, 'marque': c})
    articles[cle] = {'reference': ref, 'designation': des, 'famille': famille(des), 'marque': marque(des), 'stock': q,
                     'prix_achat_ttc': pa_ttc, 'oem': oem, 'lignes': [n], 'sans_ref': sans_ref}

res = []
for a in articles.values():
    ht = round(a['prix_achat_ttc'] / (1 + TVA / 100), 2)
    a['prix_achat'] = ht
    a['prix_vente_ht'] = round(ht * COEF, 2)
    a['taux_tva'] = TVA
    if not a['prix_achat_ttc']: a_completer.append(f"N° {'/'.join(map(str, a['lignes']))} {a['reference']} — {a['designation']} : prix d'achat non indiqué")
    if a['sans_ref']: a_completer.append(f"N° {a['lignes'][0]} {a['designation']} : référence non indiquée, créée sous {a['reference']}")
    if len(a['lignes']) > 1: a_completer.append(f"N° {' + '.join(map(str, a['lignes']))} {a['reference']} : même référence, regroupée (stock {a['stock']})")
    res.append({k: a[k] for k in ['reference', 'designation', 'famille', 'marque', 'stock', 'prix_achat_ttc', 'prix_achat', 'prix_vente_ht', 'taux_tva', 'oem']})

json.dump({'source': 'liste_pieces_jaya_machine_v13.xlsx (01/12/2026)', 'coefficient_vente': COEF, 'articles': res}, open(out_json, 'w'), ensure_ascii=False, indent=1)
with open(out_csv, 'w', newline='', encoding='utf-8-sig') as f:
    w = csv.writer(f, delimiter=';')
    w.writerow(['reference', 'designation', 'famille', 'marque', 'references_oem', 'prix_achat_ttc', 'prix_achat_ht', 'prix_vente_ht', 'taux_tva', 'stock'])
    for a in res:
        w.writerow([a['reference'], a['designation'], a['famille'], a['marque'] or '', '; '.join(o['reference'] for o in a['oem']),
                    str(a['prix_achat_ttc']).replace('.', ','), str(a['prix_achat']).replace('.', ','), str(a['prix_vente_ht']).replace('.', ','), a['taux_tva'], a['stock']])
open(out_rapport, 'w').write('\n'.join(a_completer) + '\n')
tot = sum(a['stock'] * a['prix_achat_ttc'] for a in res)
print(len(lignes), 'lignes ->', len(res), 'articles ;', sum(a['stock'] for a in res), 'pièces ; valeur TTC', tot, '; à compléter :', len(a_completer))
from collections import Counter; print(Counter(a['famille'] for a in res)); print(Counter(a['marque'] for a in res))
print(Counter(o['marque'] for a in res for o in a['oem']))
