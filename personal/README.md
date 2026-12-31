# Fork personal de T3 Code: YouTrack como gestor de tareas

Un experimento: extender un programa abierto con un parche pequeño y mantenerlo con agentes. La
rama `personal` es una nightly del original más unos pocos commits. No se envía nada al original,
que no acepta funciones nuevas de fuera.

## Qué añade

- `packages/issue-tracker-youtrack`: todo lo propio de YouTrack.
- El enganche: unas líneas en ficheros del original. Son las que pueden chocar al actualizar:
  `git diff <nightly>..personal --stat -- apps packages/client-runtime`.
- `personal/`: esta carpeta, que el original no conoce.

## Conectar YouTrack

En **Ajustes → Control de código y tareas → YouTrack**, la dirección (`equipo.youtrack.cloud`, o la
completa si el servidor es propio) y un token permanente. Después, en la misma pantalla, se vincula
cada proyecto de T3 con uno o varios de YouTrack.

- Los estados son los de cada proyecto. Si el estado lo gobierna una máquina de estados, se ofrecen
  sus movimientos por su nombre, porque YouTrack no dice a qué estado lleva cada uno.
- La búsqueda entiende la sintaxis de YouTrack (`State: Verificar`). Si no es válida, o si tiene
  comillas o llaves que podrían sacarla del proyecto vinculado, busca las palabras. `#12` o `ABC-12` encuentra esa tarea.
- Las etiquetas tienen que existir: una creada desde aquí sería privada de la cuenta del token.
- Lo que se crea, comenta o cambia avisa a la gente como si se hiciera en YouTrack.

No se ve la prioridad (el contrato de tareas de T3 no tiene sitio), ni las reacciones, ni los
adjuntos que nadie citó en el texto, ni si un comentario tiene visibilidad restringida. El clic en
un enlace de YouTrack dentro de un hilo abre el navegador, como con Jira. Las aplicaciones móviles
no llevan parche: enseñan un icono genérico y, donde haga falta un nombre, `youtrack`.

## Instancia de prueba

Vive aparte del T3 de diario: servicio `t3code-fork.service`, datos en `~/.t3-fork`, puerto 3873
solo en local.

| Qué                          | Cómo                                                                                    |
| ---------------------------- | --------------------------------------------------------------------------------------- |
| Compilar y poner en marcha   | `personal/desplegar.sh` (con todo confirmado en git)                                    |
| Volver a la versión anterior | `personal/volver.sh`; si la nueva migró la base, avisa y pide `--con-datos`             |
| Enlace nuevo para entrar     | `personal/entrar.sh`                                                                    |
| Publicarla en la tailnet     | `tailscale serve --bg --https=8443 http://127.0.0.1:3873` (una vez)                     |
| Ver cómo está                | `systemctl --user status t3code-fork`; registros en `userdata/logs`                     |
| Probar escrituras sin avisar | `pnpm --filter @t3tools/issue-tracker-youtrack fake` y conectar `http://localhost:8099` |
| Apagarla del todo            | `systemctl --user disable --now t3code-fork`                                            |

Antes de cada cambio de versión se copia la base a `~/.t3-fork/respaldos/<fecha>-m<migración>`, y sin
esa copia no se sigue. Quedan las cinco últimas y siempre la previa a la última migración. Recuperar
una a mano: parar el servicio, borrar `userdata/statev2.sqlite*` y copiar las de esa carpeta.

Hace falta el Node que pide `package.json`, pnpm y `patchelf` en
`~/.local/share/t3fork-toolchain/node-v<versión>-linux-x64/bin`, aparte de los del sistema.

## Actualizar

`personal/actualizar.sh <tag>` trae esa nightly, pone encima los commits del fork en una rama
`update/<número>` con su propio worktree, instala y pasa los tests y `check:changed`. No despliega ni
mueve `personal`. Si se para, dice por qué; arreglado y confirmado, se sigue con `--seguir`.

Que salga en verde no basta. Antes de desplegar, a ojo:

1. **Jira y Linear.** Lo que les arreglen o añadan suele hacerle falta a YouTrack, y no da conflicto
   porque su paquete es otro. El guion enseña qué ficheros cambiaron; hay que leer esos commits y
   decidir uno a uno si nos toca.
2. **El contrato de tareas.** Un campo o una capacidad nueva es opcional para que compile, así que
   nadie avisa de que YouTrack no la tiene.
3. **Listas a mano del original.** Buscar `"jira"` fuera de su paquete: cada sitio nuevo que la nombre
   es un sitio donde quizá falte `youtrack`.
4. **`AGENTS.md`.** Es lo que lee el agente que mantiene esto; si cambia, cambian sus reglas.
5. **Migraciones.** Si las hay, la versión vieja no arranca con la base nueva: la vuelta atrás es
   `volver.sh --con-datos` y pierde lo hecho desde entonces.

Después: `desplegar.sh` desde el worktree nuevo, recorrer Ajustes, lista, tarea y búsqueda en un
navegador, y mover `personal` a la rama nueva.

## Comprobar un cambio

```sh
source personal/entorno.sh
(cd packages/issue-tracker-youtrack && pnpm test)
personal/probar-respaldos.sh # si se toca desplegar, volver o entorno; no usa la instancia
(cd apps/server && vp test run src/issue src/mcp/toolkits/issues)
con_tope 7G vp run check:changed <nightly> --compact
```

`check:changed` necesita que se le diga la nightly de partida: si no, compara con el `main` del
original y da por cambiado todo lo que haya entre medias.
