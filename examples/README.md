# Exemples d'import

## CSV - liste d'athlètes

Fichier : `athletes-import.csv`

Colonnes obligatoires :

| Colonne | Valeurs |
|---|---|
| `prenom` | texte |
| `nom` | texte |
| `categorie` | `EA`, `PO`, `BE`, `MI`, `CA`, `JU`, `ES`, `SE`, `MA` |
| `sexe` | `F`, `M`, `Fille`, `Garçon` |

Le séparateur peut être le point-virgule ou la virgule. Les en-têtes sans accent (`prenom`, `categorie`) et avec accent (`prénom`, `catégorie`) sont acceptés.

## JSON - liste d'athlètes

Fichier : `athletes-import.json`

```json
{
  "athletes": [
    {
      "firstName": "Lina",
      "lastName": "Martin",
      "category": "BE",
      "sex": "F"
    }
  ]
}
```

L'identifiant `id` est facultatif pour un import d'athlètes seul. Il est généré automatiquement s'il manque.

## JSON complet

Fichier : `import-complet.json`

Champs racine :

- `clubName` : facultatif ;
- `athletes` : obligatoire ;
- `competitions` : facultatif ;
- `customEvents` : facultatif.

Lorsqu'une compétition contient des participants ou des résultats, leurs `athleteId` doivent correspondre aux `id` présents dans `athletes`. Les identifiants d'épreuves standard sont notamment `50m`, `80m`, `120m`, `1000m`, `2000m`, `50mH`, `80mH`, `100mH`, `200mH`, `height`, `pole`, `long`, `triple`, `shot`, `discus`, `hammer`, `javelin`, `walk1000`, `walk2000`, `walk3000`, `relay4x60` et `relay4x60mixed`.

## Modes d'import

- **Ajouter et mettre à jour** : fusionne les athlètes par prénom + nom + catégorie + sexe, et les compétitions par `id`.
- **Remplacer** : remplace les athlètes, compétitions et épreuves personnalisées actuels.
