# ⛰️ GPX Planner

Fork experimental del analizador original orientado a una planificación visual de rutas: mapa protagonista, búsqueda de lugares, puntos ordenables y edición directa del recorrido.

Analizador de rutas GPX con mapas interactivos y perfiles altimétricos coloreados por pendiente.

## Funcionalidades

- 📂 **Carga de archivos GPX** desde el dispositivo
- 🗺️ **Mapa interactivo** (OpenStreetMap + Leaflet)
- 📊 **Perfil altimétrico** coloreado por pendiente (ECharts)
- ⛰️ **Detección automática de subidas y puertos** con categoría, desnivel y pendientes
- 📍 **Ubicación GPS sobre la ruta** con distancia al track y kilómetro más cercano
- 🛣️ **Porcentaje estimado de pavimento, pista y sendero** con HeiGIT y OpenStreetMap
- 🎨 **Comparación multitrack** con varias rutas y colores en un mismo mapa
- ✏️ **Creador y editor de rutas** con inversión, eliminación de puntos y variantes
- 🖼️ **Miniaturas con silueta y perfil** de los tracks guardados
- 💾 **Guardado local y en la nube** (IndexedDB + Supabase)
- 🔄 **Sincronización entre móvil y ordenador** mediante acceso seguro por correo
- 📱 **PWA instalable** en Android, iOS y escritorio
- 📶 **Funciona offline** (Service Worker)

El analizador muestra el nombre, la distancia, los desniveles y las altitudes en una tarjeta flotante sobre el mapa. Pulsa Perfil, Superficie o Subidas para abrir cada sección y desplázate dentro del panel. Para cerrarlo, pulsa de nuevo el botón activo, la × o Escape. Al elegir una subida se resalta el tramo en el mapa y se amplía su perfil. Guardar ruta sigue disponible en el menú de opciones (•••).

La capa de fuentes mantiene un corredor de 400 m a lo largo de la ruta. Los datos de OpenStreetMap no garantizan la potabilidad ni el estado actual.

## Planificación inteligente

- **Lugares** permite combinar categorías, buscar en el mapa visible o elegir un radio de 250 m a 5 km alrededor del trazado, el inicio o el destino. El kilómetro de paso corresponde a la proyección más próxima sobre la ruta. La separación se mide en línea recta y no incluye el desvío por caminos. Se muestran los primeros 60 resultados según el orden elegido.
- La búsqueda consulta OpenPOIService de HeiGIT con la clave configurada para rutas y recurre a Overpass de Private.coffee si falla. Se envían las zonas consultadas y las categorías. La cobertura de cada proveedor puede variar. Las respuestas válidas se guardan por zona durante 24 horas, o cinco minutos si están vacías. Si faltan zonas, repite la búsqueda para recuperar los resultados pendientes. Puedes cancelarla en cualquier momento.
- **Alternativas** compara distancia, ascenso estimado, pendiente máxima de subida en intervalos de al menos 100 m y firme según los datos disponibles. El comparador se refiere al tramo seleccionado.
- **Circulares** ordena hasta tres propuestas por distancia, orientación y desnivel positivo. El objetivo es opcional y no garantiza una coincidencia exacta. La diferencia se indica en metros.

## Superficie estimada

Crear aprovecha los datos de firme y tipo de vía que [HeiGIT](https://giscience.github.io/openrouteservice/api-reference/endpoints/directions/extra-info/surface) devuelve con el recorrido. Los porcentajes se ponderan por distancia. Pavimento incluye asfalto, hormigón y adoquines. Pista y Sendero se distinguen con el tipo de vía cuando está disponible.

Para analizar un GPX sin datos de firme se envía una muestra de coordenadas a HeiGIT en grupos de hasta 41 puntos. Se compara el recorrido en bicicleta con el original y, si la cobertura es baja, se prueba también a pie. El archivo y el trazado original no se modifican. Se descartan desvíos y muestras separadas más de 25 m. Las vías paralelas cercanas pueden dar lugar a errores. Si no se identifica ningún tramo se consultan vías próximas en Overpass de Private.coffee.

La aplicación indica el porcentaje identificado y mantiene el resto en «Sin datos». Las estimaciones se guardan en la caché local durante siete días. Si falla la consulta, se puede reintentar desde Analizar → Superficie.

Para comprobar la lógica ejecuta `node --test tests/*.test.cjs`. Con Playwright y Chrome disponibles, ejecuta `node tests/planner-browser.cjs`. Las variables de entorno `POI_LIVE=1`, `PLANNER_LIVE=1` y `SURFACE_LIVE=1` prueban los servicios reales de lugares, rutas y superficies en Madrid. Ejecuta cada modo por separado.


## Escala de pendientes

| Color | Rango | Tipo |
|-------|-------|------|
| 🟩 Verde | 0% - 3% | Llano |
| 🟨 Amarillo | 3% - 6% | Subida suave |
| 🟧 Naranja | 6% - 10% | Subida exigente |
| 🔴 Rojo | 10% - 15% | Puerto duro |
| 🟤 Granate | 15% - 20% | Muro |
| ⬛ Negro | > 20% | Pared |
| 🔵 Azul | < 0% | Descenso |

## Tecnologías

- [Leaflet](https://leafletjs.com/) - Mapas
- [ECharts](https://echarts.apache.org/) - Gráficos
- [TailwindCSS](https://tailwindcss.com/) - Estilos
- IndexedDB - Caché local y funcionamiento sin conexión
- Supabase - Autenticación y almacenamiento sincronizado con RLS

## Despliegue

Hospedado en GitHub Pages: [https://eduardocvk.github.io/gpx_planner/](https://eduardocvk.github.io/gpx_planner/)

La base de datos se versiona mediante las migraciones incluidas en `supabase/migrations`.

## Integraciones de rutas

### Posible integración futura con Garmin

Una sincronización automática completa requeriría el [Garmin Connect Developer Program](https://developer.garmin.com/gc-developer-program/overview/):

- **Courses API** para publicar recorridos en Garmin Connect y sincronizarlos con dispositivos compatibles.
- **Activity API** para recibir actividades realizadas, disponibles también como FIT, GPX o TCX.
- Aprobación de Garmin para uso empresarial, OAuth 2.0 y un backend seguro. En este proyecto el backend podría implementarse con Supabase Edge Functions; los secretos no deben incluirse en el frontend estático.

Garmin no ofrece una API pública de consumo que permita leer y escribir los recorridos privados de una cuenta personal sin esa aprobación. Como alternativa futura, la API oficial de Strava sí permite listar rutas propias y exportarlas como GPX mediante OAuth.

## Comprobación local

Aplicación estática, sin compilación ni dependencias npm. Servir la raíz con un servidor HTTP local. Las pruebas de regresión se ejecutan con `node --test tests/fountains.test.cjs`.
