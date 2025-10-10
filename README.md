# Small Scrcpy Launcher

_Una interfaz gráfica para [scrcpy](https://github.com/Genymobile/scrcpy)_

**Small Scrcpy Launcher** es una interfaz gráfica diseñada para hacer más accesible y práctica la experiencia de uso de [scrcpy](https://github.com/Genymobile/scrcpy), el reconocido proyecto de [Genymobile](https://github.com/Genymobile) que permite mostrar y controlar dispositivos Android desde una computadora mediante ADB.

A diferencia de scrcpy, que opera principalmente desde la línea de comandos, este launcher ofrece un entorno visual intuitivo orientado al usuario común, simplificando la ejecución y organización de las aplicaciones Android reflejadas en el PC.

## Características

 - **Interfaz visual amigable**: inicia scrcpy sin comandos ni configuraciones complejas
 - **Anclaje opcional en pantalla**: fija el programa al borde superior izquierdo del monitor para acceso rápido con solo llevar el cursor a la esquina
 - **Extracción automática de iconos**: presentación limpia y organizada de las aplicaciones Android
 - **Preferencias individuales**: cada aplicación recuerda su modo de visualización o configuración personalizada
 - **Acceso permanente**: el botón anclado permanece visible y ofrece acceso inmediato a todas las funciones

## Agradecimientos

Este proyecto existe gracias al trabajo y la generosidad del equipo de **Genymobile**, creadores de [scrcpy](https://github.com/Genymobile/scrcpy), una herramienta excepcional de código abierto que hace posible el control remoto de dispositivos Android desde el PC.

Small Scrcpy Launcher se apoya en scrcpy como base técnica, pero no modifica su código original. Su objetivo es complementar esa herramienta con una interfaz más cómoda y orientada al usuario, aportando fluidez y simplicidad al flujo de trabajo.

## Requisitos previos

El dispositivo Android requiere al menos API 21 (Android 5.0).

Asegúrate de haber [habilitado la depuración USB](#paso-1-activar-las-opciones-de-desarrollador) en tu dispositivo.

En algunos dispositivos (especialmente Xiaomi), es posible que necesites habilitar una opción adicional **Depuración USB (configuración de seguridad)** para controlarlo con el teclado y el mouse. Es necesario reiniciar el dispositivo una vez activada esta opción.

## Configuración del dispositivo

### Paso 1: Activar las opciones de desarrollador

Cada marca organiza las opciones de forma diferente. En la mayoría de los casos:

1. Abre **Configuración**
2. Entra en **Acerca del teléfono** o **Información del dispositivo**
3. Busca **Número de compilación** (en algunos modelos puede tener otro nombre)
4. Toca varias veces hasta ver el mensaje _"¡Ahora eres desarrollador!"_

Si no sabes exactamente dónde está esta opción, existen cientos de tutoriales en YouTube. Busca: _"activar opciones de desarrollador [tu marca y modelo]"_.

[Ver búsqueda general en YouTube](https://www.youtube.com/results?search_query=activar+opciones+de+desarrollador+Android)

### Paso 2: Activar la depuración USB

Una vez dentro del menú de **Opciones de desarrollador**:

1. Activa **Depuración USB**
2. Activa **Instalar aplicaciones mediante USB**
3. Si está disponible, activa **Depuración USB (configuración de seguridad)**

> **Nota de seguridad:** No hay riesgo en tener activadas estas opciones, ya que Android **siempre pedirá tu autorización** antes de permitir una conexión nueva por USB o Wi-Fi. Aun así, si prefieres más control, puedes desactivarlas cuando no las uses.

### Paso 3: Mantener el dispositivo despierto

Para que las pantallas secundarias sigan activas, tu teléfono debe permanecer **desbloqueado y con la pantalla encendida**. Existen tres formas de lograrlo:

**Opción 1: Desde la aplicación**

En la configuración de Small Scrcpy Launcher activa _"Apagar la pantalla del dispositivo manteniéndolo desbloqueado"_. Esto apaga el panel sin bloquear el sistema.

**Opción 2: Modo "Mantener pantalla encendida"**

Algunos dispositivos incluyen esta opción directamente en el sistema o en el menú rápido.

**Opción 3: Mantener activo al cargar**

En las _Opciones de desarrollador_, activa **Mantener pantalla encendida mientras se carga** (_Stay awake_).

### Paso 4: Conectar el teléfono

**Por USB:**

1. Asegúrate de que la pantalla del teléfono esté encendida
2. Conecta el cable USB al PC y al teléfono
3. Cuando aparezca _"¿Permitir depuración USB?"_, pulsa **Permitir**
4. Opcionalmente, marca _"Confiar siempre en este equipo"_ si usas siempre la misma computadora

**Por Wi-Fi (Android 11+):**

1. En **Opciones de desarrollador**, activa **Depuración inalámbrica**
2. Se mostrará una dirección IP y un puerto (ejemplo: `192.168.1.5:5555`)
3. Copia esos datos y escríbelos en el campo _Conexión Wi-Fi_ del programa
4. Si todo está correcto, se conectará sin cable

> **Sugerencia:** Si tienes acceso root, hay aplicaciones que simplifican este proceso.

### Desactivar las opciones de desarrollador

Si alguna aplicación (por ejemplo, una app bancaria) te pide desactivarlas:

1. Ve a **Configuración → Opciones de desarrollador**
2. Desactiva la casilla superior **Opciones de desarrollador**

Para volver a usar Small Scrcpy Launcher, reactívalas siguiendo los pasos anteriores.

## Limitaciones conocidas

 - Algunos modelos recientes con sistemas modificados por el fabricante no permiten crear pantallas o ventanas secundarias. Esta limitación no afecta al mirroring general, que seguirá funcionando con normalidad.
 - En algunos dispositivos Samsung o Huawei puede aparecer un aviso adicional de permisos al conectar. Acepta únicamente los relacionados con la depuración o instalación por USB.

## Solución de problemas

**El programa no detecta tu teléfono:**

 - Prueba con otro cable USB (asegúrate de que sea para datos, no solo carga)
 - Comprueba que la **Depuración USB** y la **Instalación por USB** sigan activadas
 - Reinicia el dispositivo después de activar las opciones de desarrollador

**La conexión Wi-Fi falla:**

 - Verifica que el teléfono y la PC estén en la misma red
 - Confirma que la dirección IP y el puerto sean correctos
 - Asegúrate de que ningún firewall esté bloqueando la conexión

## Apoyar el proyecto

Si Small Scrcpy Launcher te resulta útil y quieres apoyar su desarrollo, puedes:

 - [GitHub Sponsors](https://github.com/sponsors/TU_USUARIO)
 - [Ko-fi](https://ko-fi.com/TU_USUARIO)
 - [PayPal](https://paypal.me/TU_USUARIO)

Cualquier contribución es apreciada y ayuda a mantener el proyecto activo. ¡Gracias!

## Recursos

 - [scrcpy - Repositorio oficial](https://github.com/Genymobile/scrcpy)
 - [Documentación de scrcpy](https://github.com/Genymobile/scrcpy#user-documentation)

## Licencia

Este proyecto está licenciado bajo la Licencia MIT. Ver el archivo [LICENSE](LICENSE) para más detalles.

scrcpy está licenciado bajo Apache License 2.0.

    Copyright (C) 2018 Genymobile
    Copyright (C) 2018-2025 Romain Vimont
