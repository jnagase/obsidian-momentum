// Texts shared by every area: buttons of the form and confirm dialogs, the sidebar link.
export const en = {
  "common.save": "Save",
  "common.cancel": "Cancel",
  "common.close": "Close",
  "common.confirm": "Confirm",
  "common.add": "Add",
  "common.create": "Create",
  "common.today": "Today",
  "common.searchEmoji": "Search emoji…",
  "common.openInSidebar": "⇥ open in sidebar",
  "common.onlyHttpLinks": "Only HTTP(s) links can be opened.",
} as const;

export const pt: Record<keyof typeof en, string> = {
  "common.save": "Salvar",
  "common.cancel": "Cancelar",
  "common.close": "Fechar",
  "common.confirm": "Confirmar",
  "common.add": "Adicionar",
  "common.create": "Criar",
  "common.today": "Hoje",
  "common.searchEmoji": "Buscar emoji…",
  "common.openInSidebar": "⇥ abrir na barra lateral",
  "common.onlyHttpLinks": "Só é possível abrir links HTTP(s).",
};
