# Fork personal de T3 Code: YouTrack como gestor de tareas

Extender un programa abierto con un parche pequeño y mantenerlo con agentes. La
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

## El T3 de diario

El fork es el T3 de diario: mismo servicio (`t3code.service`), datos (`~/.t3`), puerto (3773) y
emparejamientos que el oficial. Solo añade `t3code.service.d/fork.conf`, que sale de
`personal/fork.conf`. No se actualiza solo.

| Qué                            | Cómo                                                                                    |
| ------------------------------ | --------------------------------------------------------------------------------------- |
| Probar una versión aparte      | `personal/desplegar.sh --probar`, y para entrar `personal/entrar.sh --prueba`           |
| Ponerla en el diario           | `personal/desplegar.sh` (con todo confirmado en git)                                    |
| Volver a la versión anterior   | `personal/volver.sh`; si la nueva migró la base, avisa y pide `--con-datos`             |
| Ver cómo acabó lo anterior     | `cat ~/.t3-fork/activacion.txt`: la última línea empieza por `FIN`                      |
| Enlace nuevo para entrar       | `personal/entrar.sh`                                                                    |
| Ver cómo está                  | `systemctl --user status t3code`; registros en `~/.t3/userdata/logs`                    |
| Probar escrituras sin avisar   | `pnpm --filter @t3tools/issue-tracker-youtrack fake` y conectar `http://localhost:8099` |
| Quitar la prueba de la tailnet | `tailscale serve --https=8443 off`                                                      |

**Desplegar y volver reinician el diario y cortan a quien esté trabajando**, así que se niegan si hay
hilos con un turno en marcha; `--forzar` se lo salta. No ven lo que un hilo parado dejara en segundo
plano (un servidor, una compilación): también se corta.

El cambio lo hace una unidad de systemd aparte, porque quien lo pide puede ser un agente que vive
dentro del servicio. **Si eres ese agente:** la orden vuelve enseguida y el cambio espera hasta diez
minutos a que acabes tu turno. Termínalo, y lee el resultado en el siguiente.

Si la versión nueva no responde en cinco minutos, o se cae en el medio minuto siguiente, vuelve sola la
de antes con sus datos.

**Si se corta a medias** (se va la luz, alguien mata el proceso), `activacion.txt` no acaba en `FIN` y
nadie deshace nada. `systemctl --user start t3code`: si responde, ya está; si no,
`personal/volver.sh --con-datos --forzar`. El `--forzar` hace falta siempre que el servidor esté caído:
los turnos que cortó siguen apuntados como en marcha, y nadie los va a acabar. Si se niega porque no
puede respaldar la base, el corte la ha dañado: para el servicio, mueve
`~/.t3/userdata/statev2.sqlite*` a otra carpeta, copia en su sitio el `statev2.sqlite` del último
respaldo y repite `volver.sh`. Si lo que se usaba antes era el oficial, se vuelve a él como se explica
más abajo.

Antes de cada cambio se copian la base, `settings.json`, `keybindings.json` y `secrets` a
`~/.t3/respaldos-fork/<fecha UTC>-m<migración>`; sin esa copia, o sin disco para poder volver, no se
sigue. Quedan las cinco últimas, la previa a la última migración y las que lleven dentro un fichero
`conservar`: lo pone `volver.sh --con-datos` en la que guarda lo que se deja atrás, y se borran a mano.
Al volver solo se recupera la base. Recuperar una a mano: parar el servicio, mover
`~/.t3/userdata/statev2.sqlite*` a otra carpeta y copiar el `statev2.sqlite` del respaldo.

La prueba aparte usa sus propios datos, en `~/.t3-fork/userdata`, no una copia de los del diario: con
ellos lanzaría otra vez sus tareas programadas.

Hace falta el Node que pide `package.json`, pnpm y `patchelf` en
`~/.local/share/t3fork-toolchain/node-v<versión>-linux-x64/bin`, aparte de los del sistema.

## Volver al T3 oficial

Desde una terminal por SSH, no desde un hilo, con una nightly **igual o posterior** a la del fork
(`git describe --tags --abbrev=0 personal`): una más vieja no abre la base.

```sh
npx t3@<versión sin la v> service install --base-dir ~/.t3
rm ~/.config/systemd/user/t3code.service.d/fork.conf
systemctl --user daemon-reload
systemctl --user restart t3code
```

En ese orden: hasta el `rm` sigue mandando el fork, así que si `npx` falla no se ha perdido nada. Si dice
que ya estaba instalado, se sigue igual. Los dos reinicios cortan a quien esté trabajando.

Se conservan hilos, proyectos y emparejamientos, y vuelve a actualizarse solo. YouTrack desaparece de
las tareas. Para regresar al fork, `personal/desplegar.sh`. Si el oficial ya ha migrado la base más allá
de lo que entiende el fork, no arranca y sigue el oficial: antes hay que actualizar el fork.

## Actualizar

`personal/actualizar.sh <tag>` trae esa nightly, pone encima los commits del fork en una rama
`update/<número>` con su propio worktree, instala y pasa los tests y `check:changed`. No despliega ni
mueve `personal`. Si se para, dice por qué; arreglado y confirmado, se sigue con `--seguir`.

El remoto del original se llama `original`, no `upstream`: T3 toma `upstream` como dueño del proyecto y
llenaría la lista de tareas con las incidencias públicas del original.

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

Después, desde el worktree nuevo: `desplegar.sh --probar`, recorrer Ajustes, lista, tarea y búsqueda en
un navegador, mover `personal` a la rama nueva y `desplegar.sh`, que ya no vuelve a compilar.

## Comprobar un cambio

```sh
source personal/entorno.sh
(cd packages/issue-tracker-youtrack && pnpm test)
personal/probar-activacion.sh # si se toca desplegar, activar, volver o entorno; todo simulado
(cd apps/server && vp test run src/issue src/mcp/toolkits/issues)
con_tope 7G vp run check:changed <nightly> --compact
```

`check:changed` necesita que se le diga la nightly de partida: si no, compara con el `main` del
original y da por cambiado todo lo que haya entre medias.
