# Enphase Envoy for Sowel

A [Sowel](https://sowel.org) plugin that reads an **Enphase IQ Gateway / Envoy-S** over your local
network: solar production, grid import and export, whole-house consumption, and every
micro-inverter. Read-only: it never changes anything on the gateway.

*Version française plus bas.*

## What you get

| Sowel device | Data | Read every |
|---|---|---|
| `Enphase production` | power (W), energy (Wh), lifetime counter, power per phase | 15 s |
| `Enphase reseau` (grid) | power (W, positive = bought, negative = sold), signed energy, lifetime import and export, voltage, frequency, power per phase | 15 s |
| `Enphase consommation` (house) | power and energy, computed as production + grid | 15 s |
| `Enphase micro <serial>` | power, energy, lifetime counter, energy today, DC voltage and current, AC voltage, temperature, last report | 60 s |

The meter devices need a *Metered* gateway with its current clamps enabled; without consumption
clamps you still get production and the micro-inverters.

Lifetime counters are turned into the energy deltas Sowel's energy module expects. A restart,
a counter reset, a failed read or a rounding never adds energy twice or a whole counter at once.

### Using it in Sowel

- Bind `Enphase reseau` to a **main energy meter** and `Enphase production` to an **energy
  production meter**: Sowel's energy page then shows self-consumption, purchases and sales.
- Bind each `Enphase micro …` to a **solar panel** equipment in the zone where the panel is.
- Do **not** bind `Enphase consommation` as a meter: Sowel already derives the house consumption
  from the grid and the production, so it would be counted twice.

## Setup

1. In Sowel, **Administration > Connections > Add > Personal sources**, add this repository,
   then install **Enphase Envoy**.
2. Fill in its settings:
   - **Gateway address**: the gateway's IP address. Reserve it in your router so it never changes.
     If it changes anyway, the plugin finds the gateway again on the same network (by its serial
     number) after two minutes without an answer, and keeps the new address.
   - **Enphase account email and password**: the account you use in the Enphase app. Firmware 7
     and later only answers with an access token; the plugin uses the account to get one, and
     renews it on its own before it expires (owner tokens last a year).
   - Or, instead of the account, paste a token from <https://entrez.enphaseenergy.com> in
     **Access token**; it then works until that token expires.

Accounts with two-factor authentication cannot renew the token automatically: paste a token by
hand instead.

The email, password and token stay in Sowel's settings on your server. The only calls outside
your network are the token requests to Enphase.

## Tested with

- Envoy-S Metered (EU, three-phase), firmware D8.3, IQ7+ and IQ8P micro-inverters.

Other models and firmware 7+ should work the same way; reports are welcome.

## Development

```sh
npm ci
npm test          # unit tests (vitest)
npm run build     # compiles src/ to dist/
ENVOY_HOST=192.168.1.50 ENVOY_TOKEN=... node scripts/dry-run.mjs 40
```

`scripts/dry-run.mjs` runs the built plugin against a real gateway with a fake Sowel that only
prints what it would receive.

A release is published by pushing a tag `vX.Y.Z` that matches the version in `manifest.json` and
`package.json`.

## Licence

[AGPL-3.0](LICENSE), like Sowel.

---

# Enphase Envoy pour Sowel (français)

Extension [Sowel](https://sowel.org) qui lit une passerelle **Enphase IQ Gateway / Envoy-S** sur
votre réseau local : production solaire, achat et revente au réseau, consommation de la maison et
chaque micro-onduleur. Elle ne fait que lire : elle ne modifie jamais rien sur la passerelle.

## Installation

1. Dans Sowel, **Administration > Connexions > Ajouter > Sources personnelles**, ajoutez ce dépôt,
   puis installez **Enphase Envoy**.
2. Remplissez ses réglages :
   - **Adresse de la passerelle** : son adresse IP. Réservez-la dans votre box pour qu'elle ne
     change pas.
     Si elle change quand même, le plugin retrouve la passerelle sur le même réseau (par son numéro
     de série) après deux minutes sans réponse, et garde la nouvelle adresse.
   - **E-mail et mot de passe du compte Enphase** : ceux de l'application Enphase. Depuis la
     version 7, la passerelle exige un jeton d'accès ; l'extension l'obtient avec ce compte et le
     renouvelle seule avant qu'il expire (un jeton propriétaire dure un an).
   - Ou bien, sans compte, collez un jeton venant de <https://entrez.enphaseenergy.com> dans
     **Jeton d'accès** ; il servira jusqu'à son expiration.

Un compte avec double authentification ne peut pas renouveler le jeton tout seul : collez alors un
jeton à la main.

## Dans Sowel

- Reliez `Enphase reseau` à un **compteur principal** et `Enphase production` à un **compteur de
  production** : la page Énergie de Sowel affiche alors l'autoconsommation, les achats et les
  ventes.
- Reliez chaque `Enphase micro …` à un équipement **panneau solaire** dans la zone du panneau.
- Ne reliez **pas** `Enphase consommation` comme compteur : Sowel calcule déjà la consommation à
  partir du réseau et de la production, elle serait comptée deux fois.
