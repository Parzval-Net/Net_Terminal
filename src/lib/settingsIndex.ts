/**
 * Índice de ajustes individuales para el buscador de Ajustes: cada entrada lleva a su sección y la fila se
 * resalta (`label` es el título exacto de la fila, `Item` de controls.tsx). `keywords` agrega sinónimos que no
 * están en el título. Una prueba (settingsIndex.test.mjs) revisa que cada título exista en el código.
 */
export type SettingsSection = "appearance" | "highlight" | "terminal" | "alerts" | "modules" | "ai" | "credentials" | "data" | "sessions" | "about";

export interface SettingEntry {
  section: SettingsSection;
  label: string;
  keywords?: string;
}

export const SETTING_ENTRIES: SettingEntry[] = [
  // Apariencia
  { section: "appearance", label: "Interfaz", keywords: "tema claro oscuro sistema modo" },
  { section: "appearance", label: "Pestañas", keywords: "horizontales verticales disposición" },
  { section: "appearance", label: "Barra de sesiones flotante", keywords: "sidebar superpuesta" },
  { section: "appearance", label: "Tema de terminal", keywords: "esquema de color paleta importar exportar iterm windows terminal base16 xresources automático claro oscuro" },
  { section: "appearance", label: "Contraste mínimo del texto", keywords: "legibilidad minimumcontrastratio" },
  { section: "appearance", label: "Fuente", keywords: "tipografía letra" },
  { section: "appearance", label: "Tamaño", keywords: "zoom letra fuente ctrl rueda" },
  { section: "appearance", label: "Grosor del texto", keywords: "peso fuente weight" },
  { section: "appearance", label: "Grosor de la negrita", keywords: "peso fuente bold" },
  { section: "appearance", label: "Interlineado", keywords: "altura de línea" },
  { section: "appearance", label: "Cursor", keywords: "bloque barra subrayado" },
  { section: "appearance", label: "Cursor parpadeante", keywords: "blink" },
  // Terminal
  { section: "terminal", label: "Historial (scrollback)", keywords: "líneas buffer desplazamiento" },
  { section: "terminal", label: "Copiar al seleccionar", keywords: "portapapeles" },
  { section: "terminal", label: "Pegar con clic derecho", keywords: "portapapeles menú contextual" },
  { section: "terminal", label: "Marcar cada comando al enviarlo", keywords: "marcadores" },
  { section: "terminal", label: "Confirmar al cerrar", keywords: "cerrar pestaña sesión activa" },
  { section: "terminal", label: "Ciclo de vida del equipo (EoL)", keywords: "fin de vida soporte fabricante" },
  { section: "terminal", label: "Activar algoritmos legacy automáticamente", keywords: "ssh-rsa sha1 cbc compatibilidad" },
  { section: "terminal", label: "Sugerencias de comandos", keywords: "autocompletar fantasma ghost" },
  { section: "terminal", label: "Tecla para abrir la lista", keywords: "sugerencias ctrl espacio" },
  { section: "terminal", label: "Tab acepta la sugerencia", keywords: "sugerencias" },
  { section: "terminal", label: "Color de la sugerencia", keywords: "sugerencias" },
  { section: "terminal", label: "Estilo de la sugerencia", keywords: "sugerencias cursiva subrayado" },
  { section: "terminal", label: "Mostrar ayuda junto a la sugerencia", keywords: "sugerencias tooltip" },
  { section: "terminal", label: "Confirmar envío de varias líneas", keywords: "pegar bloque multilínea" },
  { section: "terminal", label: "Barra de botones", keywords: "macros comandos rápidos scripts" },
  { section: "terminal", label: "Pausa entre líneas", keywords: "serial pegar retraso" },
  { section: "terminal", label: "Historial de sugerencias", keywords: "borrar uso catálogo" },
  // Resaltado
  { section: "highlight", label: "Resaltar salida de la terminal", keywords: "resaltado sintaxis" },
  // Logs
  { section: "data", label: "Grabar logs automáticamente", keywords: "registro sesión" },
  { section: "data", label: "Hora en cada línea del log", keywords: "marca de tiempo timestamp" },
  { section: "data", label: "Nombre del archivo", keywords: "patrón log variables" },
  { section: "data", label: "Si el archivo ya existe", keywords: "anexar sobrescribir numerar" },
  { section: "data", label: "Rotación diaria", keywords: "log fecha" },
  { section: "data", label: "Ocultar secretos en los logs", keywords: "contraseñas enmascarar" },
  { section: "data", label: "Carpeta de logs", keywords: "ruta directorio" },
  // Credenciales
  { section: "credentials", label: "Bloquear tras inactividad", keywords: "bóveda contraseña maestra autobloqueo" },
  { section: "credentials", label: "Bloquear al suspender el equipo", keywords: "bóveda suspensión" },
  { section: "credentials", label: "Detener las grabaciones de log al bloquear", keywords: "datos cifrados bóveda" },
  // Importar y exportar
  { section: "sessions", label: "Sesiones", keywords: "importar exportar ntx respaldo putty securecrt mobaxterm csv" },
  { section: "sessions", label: "Carpeta de datos", keywords: "ruta directorio portable" },
  // Módulos
  { section: "modules", label: "Monitoreo", keywords: "módulo sondas icmp" },
  { section: "modules", label: "Diagnóstico", keywords: "módulo ping traceroute" },
  { section: "modules", label: "Topología", keywords: "módulo cdp lldp" },
  { section: "modules", label: "Subredes", keywords: "módulo calculadora ipv4 ipv6" },
  { section: "modules", label: "Velocidad", keywords: "módulo speedtest iperf" },
  { section: "modules", label: "Transferencias", keywords: "módulo tftp ftp sftp http" },
  { section: "modules", label: "Syslog", keywords: "módulo" },
  { section: "modules", label: "SNMP", keywords: "módulo traps oids" },
  { section: "modules", label: "Plugins", keywords: "módulo python extensiones" },
  { section: "modules", label: "Respaldos", keywords: "módulo backup configuración" },
  { section: "modules", label: "Buscar en logs", keywords: "módulo regex" },
  { section: "modules", label: "Auditoría de seguridad", keywords: "módulo hardening" },
  // Agentes IA
  { section: "ai", label: "Activar servidor MCP", keywords: "agentes claude gemini codex" },
  { section: "ai", label: "Aprobar cada comando", keywords: "mcp aprobación" },
  { section: "ai", label: "Solo lectura", keywords: "mcp agentes" },
  { section: "ai", label: "Acciones de agentes", keywords: "mcp topología cli lab notas" },
  { section: "ai", label: "Sesiones visibles para agentes", keywords: "mcp marcadas" },
  { section: "ai", label: "Logs de sesión", keywords: "mcp alcance search_logs" },
  { section: "ai", label: "Respaldos de configuración", keywords: "mcp alcance" },
  { section: "ai", label: "Notas sin protección", keywords: "mcp alcance" },
  { section: "ai", label: "Ventana de consultas", keywords: "mcp aprobación duración" },
  { section: "ai", label: "Registro de auditoría", keywords: "mcp" },
  { section: "ai", label: "Puerto", keywords: "mcp servidor" },
  // Acerca de
  { section: "about", label: "Atajos de teclado", keywords: "hoja ayuda teclas combinaciones shortcuts" },
];

/** Minúsculas y sin tildes: «tamano» encuentra «Tamaño». */
export const fold = (s: string): string => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Coincidencias del texto buscado: primero las que lo tienen en el título, luego las de palabras clave. */
export function searchSettings(query: string, entries: readonly SettingEntry[] = SETTING_ENTRIES, limit = 8): SettingEntry[] {
  const q = fold(query.trim());
  if (q.length < 2) return [];
  const title: SettingEntry[] = [];
  const other: SettingEntry[] = [];
  for (const e of entries) {
    if (fold(e.label).includes(q)) title.push(e);
    else if (e.keywords && fold(e.keywords).includes(q)) other.push(e);
  }
  return [...title, ...other].slice(0, limit);
}
