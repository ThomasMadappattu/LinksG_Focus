// Links has no CSS engine, so style sheets are accepted and ignored.
export const parse = () => ({ cssRules: [], insertRule: () => 0, deleteRule() {} });
