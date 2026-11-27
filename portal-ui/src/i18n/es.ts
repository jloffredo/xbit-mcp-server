import type { Messages } from "./messages";

export const es: Messages = {
  title: "xBit MCP portal",
  intro:
    "Pega tu clave de API de DCM para obtener tu URL de MCP personal o para administrar la que ya tienes.",
  notices: {
    "sandbox-demo":
      "Servidor de demostración: usa solo el sandbox de DCM y cualquier registro puede borrarse en cualquier momento. Las claves del sandbox cambian cada día: registra la nueva clave y tu URL de MCP sigue siendo la misma.",
  },
  switchLanguage: "English",
  switchLanguageLabel: "Switch to English",
  darkTheme: "Tema oscuro",
  lightTheme: "Tema claro",

  connectHeading: "Conectar",
  keyHelp:
    "Cada acción verifica tu clave con DCM. Al registrarte, se guarda cifrada en el servidor; esta página nunca la conserva.",
  manageHeading: "Gestionar tu registro",
  dangerHeading: "Zona de peligro",
  dangerText:
    "Al eliminarlo, tu URL deja de funcionar de inmediato y se borra la clave guardada.",

  keyLabel: "Clave de API de DCM",
  showKey: "Mostrar clave",
  hideKey: "Ocultar clave",
  keyInvalid:
    "Ingresa tu clave de API de DCM: hasta 1024 caracteres, sin espacios ni letras con tilde.",

  register: "Obtener mi URL de MCP / Actualizar clave",
  status: "Ver estado",
  reissue: "Obtener una URL nueva",
  revoke: "Eliminar registro",
  busy: "Procesando…",

  confirmReissueTitle: "¿Obtener una URL nueva?",
  confirmReissueBody: "Tu URL actual deja de funcionar de inmediato.",
  confirmReissueButton: "Obtener una URL nueva",
  confirmRevokeTitle: "¿Eliminar tu registro?",
  confirmRevokeBody: "Tu URL deja de funcionar y se borra la clave guardada.",
  confirmRevokeButton: "Eliminar registro",
  cancel: "Cancelar",

  account: (username, dcmUserId) =>
    `Cuenta de DCM: ${username} (#${dcmUserId})`,
  urlLabel: "Tu URL de MCP",
  urlWarning:
    "Guarda esta URL ahora. No se volverá a mostrar. Quien la tenga puede leer DCM en tu nombre.",
  copy: "Copiar",
  copied: "Copiada",
  copyFallback: "Presiona Ctrl+C / ⌘C para copiar",
  updated: "Clave actualizada. Tu URL actual sigue funcionando.",
  updatedHint: "¿Perdiste tu URL? Usa “Obtener una URL nueva”.",
  timestamps: {
    createdAt: "Registrada",
    keyUpdatedAt: "Clave actualizada por última vez",
    tokenIssuedAt: "URL actual emitida",
    lastUsedAt: "URL usada por última vez",
    expiresAt: "Vence si no se usa hasta",
  },
  never: "Nunca",
  notRegistered: "Todavía no hay registro.",
  notRegisteredHint: "Usa “Obtener mi URL de MCP” para crear uno.",
  revoked: "Registro eliminado. Tu URL ya no funciona.",

  errors: {
    malformed_json:
      "No se pudo leer la solicitud. Recarga la página e inténtalo de nuevo.",
    invalid_request:
      "Eso no parece una clave de API de DCM. Revisa que hayas copiado la clave completa.",
    key_rejected:
      "DCM no aceptó esta clave de API. Revisa que hayas copiado tu clave actual.",
    account_inactive: "Esta cuenta de DCM está inactiva.",
    not_registered:
      "No hay un registro para esta cuenta de DCM. Usa primero “Obtener mi URL de MCP”.",
    not_found: "El portal no encontró esa solicitud. Recarga la página.",
    method_not_allowed: "El portal rechazó esa solicitud. Recarga la página.",
    body_too_large: "La clave es demasiado larga.",
    unsupported_media: "El portal rechazó esa solicitud. Recarga la página.",
    rate_limited: "Demasiados intentos. Espera un poco e inténtalo de nuevo.",
    internal: "Algo falló en el servidor. Inténtalo más tarde.",
    dcm_unavailable:
      "No se pudo verificar la clave con DCM. Inténtalo más tarde.",
    vault_unavailable:
      "El servicio no está disponible por el momento. Inténtalo más tarde.",
    blocked:
      "La solicitud fue bloqueada. Revisa que hayas abierto el portal en su dirección habitual.",
    server_error: "El servidor no responde. Inténtalo más tarde.",
    network: "No se pudo conectar con el servidor. Revisa tu conexión.",
    unexpected_response:
      "El servidor envió una respuesta inesperada. Inténtalo más tarde.",
  },
  errorsWithWait: {
    rate_limited: (s) =>
      `Demasiados intentos. Inténtalo de nuevo en ${s} ${s === 1 ? "segundo" : "segundos"}.`,
    vault_unavailable: (s) =>
      `El servicio no está disponible por el momento. Inténtalo de nuevo en ${s} ${s === 1 ? "segundo" : "segundos"}.`,
  },
};
