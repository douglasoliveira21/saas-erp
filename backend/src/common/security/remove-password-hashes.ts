// Remove, em qualquer profundidade, propriedades "password" que guardam um hash bcrypt. Valores já
// mascarados ('***') ficam como estão.
export function removePasswordHashes(value: any): any {
  if (Array.isArray(value)) return value.map(removePasswordHashes);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value)
    .filter(([key, item]) => !(key === 'password' && typeof item === 'string' && /^\$2[abxy]\$/.test(item)))
    .map(([key, item]) => [key, removePasswordHashes(item)]));
}
