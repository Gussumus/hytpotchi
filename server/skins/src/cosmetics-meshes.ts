/**
 * Меш-косметика: 3D-модели вместо кубов. СГЕНЕРИРОВАНО tools/cosmetics-import — не править руками,
 * меняйте конфиги в tools/cosmetics-import/items и запускайте импорт заново.
 *
 * Файлы моделей — server/skins/assets/cosmetics/<id>/. Новые мод и лаунчер рисуют meshes,
 * старые их не знают и рисуют кубы из parts.
 */
import type { MeshItem } from './cosmetics.ts'

export const MESH_ITEMS: MeshItem[] = [
  {
    "id": "backpack",
    "meshes": [
      {
        "bone": "body",
        "pivot": [
          0,
          5,
          2.1
        ],
        "mesh": "cosmetics/backpack/mesh.json"
      }
    ]
  },
  {
    "id": "cat_ears",
    "name": "Лисьи ушки",
    "meshes": [
      {
        "bone": "head",
        "pivot": [
          0,
          -8,
          0
        ],
        "mesh": "cosmetics/cat_ears/mesh.json"
      }
    ]
  },
  {
    "id": "crown",
    "meshes": [
      {
        "bone": "head",
        "pivot": [
          0,
          -6.9,
          0
        ],
        "mesh": "cosmetics/crown/mesh.json"
      }
    ]
  },
  {
    "id": "horns",
    "meshes": [
      {
        "bone": "head",
        "pivot": [
          0,
          -7.5,
          -0.5
        ],
        "mesh": "cosmetics/horns/mesh.json"
      }
    ]
  },
  {
    "id": "top_hat",
    "meshes": [
      {
        "bone": "head",
        "pivot": [
          0,
          -8.3,
          0
        ],
        "mesh": "cosmetics/top_hat/mesh.json"
      }
    ]
  }
]
