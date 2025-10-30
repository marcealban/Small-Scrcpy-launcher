# Small Scrcpy Launcher

<img src="Screenshots/Main Window.png" width="400" align="right" alt="Ventana principal de Small Scrcpy Launcher" />

_Una interfaz gráfica para [scrcpy](https://github.com/Genymobile/scrcpy)_

**Small Scrcpy Launcher** es una interfaz gráfica diseñada para hacer más accesible y práctica la experiencia de uso de [scrcpy](https://github.com/Genymobile/scrcpy), el reconocido proyecto de [Genymobile](https://github.com/Genymobile) que permite mostrar y controlar dispositivos Android desde una computadora mediante ADB.

A diferencia de scrcpy, que opera principalmente desde la línea de comandos, este launcher ofrece un entorno visual intuitivo orientado al usuario común, simplificando la ejecución y organización de las aplicaciones Android reflejadas en el PC.

La interfaz muestra todas tus aplicaciones Android con sus iconos originales, permitiéndote iniciarlas con un simple clic, sin necesidad de recordar comandos ni paquetes.

<br clear="right"/>

## Descargar

Descarga la última versión desde la [página de releases](https://github.com/marcealban/Small-Scrcpy-launcher/releases/latest).

**Versiones disponibles:**
- **Setup (Instalador):** Instalación completa con accesos directos
- **Portable:** Ejecutable independiente sin instalación

### Requisitos del sistema

 - Windows 10 o Windows 11 (64-bit)
 - [scrcpy](https://github.com/Genymobile/scrcpy/releases/latest) instalado o incluido en el paquete
 - Dispositivo Android con depuración USB activada

## Características

### Interfaz visual amigable

Inicia scrcpy sin comandos ni configuraciones complejas. Todas tus aplicaciones Android se muestran de forma visual y organizada, listas para ejecutarse con un clic.

### Modo anclado para acceso instantáneo

<img src="Screenshots/WindowHide.gif" width="80%" alt="Activación del modo anclado" />

El programa puede ocultarse automáticamente en la esquina superior izquierda de tu pantalla, manteniéndose accesible sin interferir con otras aplicaciones. Simplemente activa el modo anclado y la ventana se minimizará elegantemente, lista para aparecer cuando la necesites.

### Acceso rápido desde cualquier lugar

<img src="Screenshots/OpenApp.gif" width="80%" alt="Abrir aplicación desde modo anclado" />

Con el modo anclado activado, lleva tu cursor a la esquina superior izquierda para revelar el botón de acceso rápido. Un clic y tendrás tu lista de aplicaciones disponible al instante, como un menú de inicio oculto que no interfiere con tu flujo de trabajo.

### Múltiples aplicaciones simultáneas

<img src="Screenshots/MultipleWindows.png" alt="Múltiples aplicaciones Android ejecutándose simultáneamente" />

Ejecuta varias aplicaciones de tu dispositivo Android al mismo tiempo, cada una en su propia ventana independiente. Puedes hacer mirror de la pantalla principal de tu teléfono mientras ejecutas otras apps en ventanas separadas, dejando libre el dispositivo para otros usos.

### Extracción automática de iconos

Los iconos de tus aplicaciones Android se extraen automáticamente, proporcionando una presentación limpia y familiar que hace más fácil encontrar lo que buscas.

### Preferencias individuales

Cada aplicación recuerda su configuración personalizada: modo de visualización, resolución preferida, orientación, y más. Tus ajustes se guardan automáticamente para la próxima vez.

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

Si Small Scrcpy Launcher te resulta útil y quieres apoyar su desarrollo, puedes invitarme un café:

 - [Ko-fi](https://ko-fi.com/marcealban)
 - [PayPal](https://www.paypal.com/paypalme/marcealban1)

Cualquier contribución es apreciada y ayuda a mantener el proyecto activo. ¡Gracias!

## Recursos

 - [scrcpy - Repositorio oficial](https://github.com/Genymobile/scrcpy)
 - [Documentación de scrcpy](https://github.com/Genymobile/scrcpy#user-documentation)

## Licencia

Copyright (c) 2025 Marcelo Albán

Este proyecto está licenciado bajo la Licencia MIT. Ver el archivo [LICENSE](LICENSE) para más detalles.

---

**Sobre scrcpy:**

Este proyecto utiliza [scrcpy](https://github.com/Genymobile/scrcpy), que está licenciado bajo Apache License 2.0:

    Copyright (C) 2018 Genymobile
    Copyright (C) 2018-2025 Romain Vimont

Para más información sobre la licencia de scrcpy, consulta su [repositorio oficial](https://github.com/Genymobile/scrcpy/blob/master/LICENSE).
