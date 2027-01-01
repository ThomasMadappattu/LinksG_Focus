// Third-party libraries for the Notes plugin, bundled into plugins/lib/notes-lib.js
import * as marked from 'marked';
import { renderMermaidASCII } from 'beautiful-mermaid';
export default { marked, mermaid: s => renderMermaidASCII(s, { colorMode: 'none', paddingX: 2, paddingY: 1, boxBorderPadding: 1 }) };
