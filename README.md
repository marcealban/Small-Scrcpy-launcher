# Small Scrcpy Launcher

**Small Scrcpy Launcher** es una interfaz gráfica diseñada para hacer más accesible y práctica la experiencia de uso de [scrcpy](https://github.com/Genymobile/scrcpy), el reconocido proyecto de [Genymobile](https://github.com/Genymobile) que permite mostrar y controlar dispositivos Android desde una computadora mediante ADB.

A diferencia de scrcpy, que opera principalmente desde la línea de comandos, este launcher ofrece un entorno visual intuitivo orientado al usuario común, simplificando la ejecución y organización de las aplicaciones Android reflejadas en el PC.

## Características principales

- **Interfaz visual amigable** que permite iniciar scrcpy sin comandos ni configuraciones complejas
- **Anclaje opcional en pantalla** que fija el programa al borde superior izquierdo del monitor, permitiendo acceder a él simplemente llevando el puntero hacia la esquina
  - Esta función se puede activar o desactivar según la preferencia del usuario, alternando entre modo ventana o modo anclado
- **Acceso rápido permanente** mediante un botón anclado que permanece visible y ofrece acceso inmediato a las funciones del programa
- **Extracción automática de iconos** de las aplicaciones Android para una presentación más limpia y organizada
- **Guardado de preferencias individuales** para que cada aplicación pueda recordar su modo de visualización o configuración personalizada

## Agradecimientos

Este proyecto existe gracias al trabajo y la generosidad del equipo de **Genymobile**, creadores de [scrcpy](https://github.com/Genymobile/scrcpy), una herramienta excepcional de código abierto que hace posible el control remoto de dispositivos Android desde el PC.

Small Scrcpy Launcher se apoya en scrcpy como base técnica, pero no modifica su código original. Su objetivo es complementar esa herramienta con una interfaz más cómoda y orientada al usuario, aportando fluidez y simplicidad al flujo de trabajo.

---

## Configurar tu teléfono Android

Para que el programa funcione correctamente, es necesario activar algunas opciones en tu teléfono. Los pasos son sencillos y seguros.

### Paso 1: Activar las opciones de desarrollador

Cada marca organiza las opciones de forma diferente. En la mayoría de los casos:

1. Abre **Configuración**
2. Entra en **Acerca del teléfono** o **Información del dispositivo**
3. Busca **Número de compilación** (en algunos modelos puede tener otro nombre)
4. Toca varias veces hasta ver el mensaje *"¡Ahora eres desarrollador!"*

Si no sabes exactamente dónde está esta opción, existen cientos de tutoriales en YouTube que explican cómo hacerlo para cada modelo. Puedes buscar, por ejemplo: *"activar opciones de desarrollador Redmi Note 7"* o reemplazarlo por tu marca y modelo.

[Ver búsqueda general en YouTube](https://www.youtube.com/results?search_query=activar+opciones+de+desarrollador+Android)

### Paso 2: Activar la depuración USB e instalación por USB

Cada fabricante coloca las **opciones de desarrollador** en un lugar distinto, por lo que puede variar ligeramente según el modelo. Una vez dentro de ese menú:

1. Activa **Depuración USB**
2. Activa **Instalar aplicaciones mediante USB**

En algunos teléfonos verás también la opción **Depuración USB (configuración de seguridad)**. Si está disponible, actívala.

#### Sobre la seguridad

En general, no hay riesgo en tener activadas estas opciones, ya que Android **siempre pedirá tu autorización** antes de permitir una conexión nueva por USB o Wi-Fi. Aun así, si prefieres más control, puedes desactivarlas cuando no las uses.

### Paso 3: Mantener el dispositivo despierto

Para que las pantallas secundarias (ventanas) sigan activas mientras usas el programa, tu teléfono debe permanecer **desbloqueado y con la pantalla encendida**. Si la pantalla se apaga, Android suele pausar o cerrar las ventanas.

Existen tres formas de evitarlo:

**Desde la aplicación:**  
En la configuración de Small Scrcpy Launcher activa la opción *Apagar la pantalla del dispositivo manteniéndolo desbloqueado*. Esto apaga el panel sin bloquear el sistema.

**Modo "Café" o "Mantener pantalla encendida":**  
Algunos dispositivos incluyen esta opción directamente en el sistema o en el menú rápido.

**Mantener activo al cargar:**  
En las *Opciones de desarrollador*, busca y activa **Mantener pantalla encendida mientras se carga** (o *Stay awake*).

### Paso 4: Conectar el teléfono por USB

1. Asegúrate de que la **pantalla del teléfono esté encendida**
2. Conecta el cable USB al PC y al teléfono
3. Aparecerá un mensaje: *"¿Permitir depuración USB?"* → pulsa **Permitir**
4. (Opcional) marca **"Confiar siempre en este equipo"** si usas siempre la misma computadora

### Conexión por Wi-Fi (opcional)

También puedes usar **depuración inalámbrica**, disponible en Android 11 o superior:

1. En **Opciones de desarrollador**, activa **Depuración inalámbrica**
2. Se mostrará una **dirección IP y un puerto** (por ejemplo, `192.168.1.5:5555`)
3. Copia esos datos y escríbelos en el campo *Conexión Wi-Fi* del programa
4. Si todo está correcto, se conectará sin cable

> **Nota:** Si tienes acceso root, hay aplicaciones que simplifican este proceso, activando la depuración Wi-Fi con un solo toque.

### Desactivar las opciones de desarrollador (si alguna app lo solicita)

Si alguna aplicación (por ejemplo, una app bancaria o de pagos) te pide que las desactives:

1. Ve a **Configuración → Opciones de desarrollador**
2. Desactiva la casilla superior **Opciones de desarrollador**

Cuando quieras volver a usar Small Scrcpy Launcher, repite los pasos iniciales para reactivarlas.

---

## Limitaciones conocidas

- Algunos **modelos recientes con sistemas modificados por el fabricante** no permiten crear pantallas o ventanas secundarias. Esta limitación no afecta al **mirroring general**, que seguirá funcionando con normalidad.

- En algunos **dispositivos Samsung o Huawei**, puede aparecer un aviso adicional de permisos al conectar. Acepta únicamente los relacionados con la depuración o instalación por USB.

## Solución de problemas

**Si el programa no detecta tu teléfono:**
- Prueba con otro cable USB (asegúrate de que sea para datos, no solo carga)
- Comprueba que la **depuración USB** y la **instalación por USB** sigan activadas

**Si la conexión Wi-Fi falla:**
- Asegúrate de que el teléfono y la PC estén en la **misma red**
- Verifica que la IP y el puerto sean correctos
