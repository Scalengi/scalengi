// Every conversion delegates to the published package; host owns file selection and warnings.
// Only the import and export dialogs load this module: the XML codecs stay out of the editor chunk.
import { archimateCodec } from "@scalengi/modeling/archimate";
import { bpmnCodec } from "@scalengi/modeling/bpmn";
import {
  jsonCodec,
  projectForCodec,
  type CodecProjection,
  type DiagramCodec,
  type DiagramDocument,
} from "@scalengi/modeling/core";
import { diagramXmlCodec } from "@scalengi/modeling/diagram-xml";
import { umlXmiCodec } from "@scalengi/modeling/uml";
import { registry } from "./registry.js";
export const codecs = [
  jsonCodec,
  bpmnCodec,
  archimateCodec,
  umlXmiCodec,
  diagramXmlCodec,
];
export type ExportOption = {
  codec: DiagramCodec;
  /** What the file will hold, and what it leaves out. */
  projection: CodecProjection;
};
/**
 * File formats worth offering for this canvas: a notation format appears only
 * when the canvas holds at least one of its shapes. JSON is always offered.
 */
export function exportOptions(document: DiagramDocument): ExportOption[] {
  return codecs.flatMap((codec) => {
    if (!codec.encode) return [];
    const projection = projectForCodec(document, registry, codec);
    return !codec.carries || projection.document.nodes.length
      ? [{ codec, projection }]
      : [];
  });
}
/**
 * The codec able to read a file, from its content first (a BPMN file saved
 * as .xml is still BPMN), then from its extension.
 */
export function detectCodec(
  source: string,
  fileName: string,
): DiagramCodec | undefined {
  const head = source.slice(0, 4000);
  const byId = (id: string) => codecs.find((codec) => codec.id === id);
  if (/^\s*[{[]/.test(head)) return byId("json");
  // Namespaces identify the format of a file; they are never fetched.
  if (/http:\/\/www\.omg\.org\/spec\/BPMN\/20100524\/MODEL/.test(head))
    return byId("bpmn");
  if (/http:\/\/www\.opengroup\.org\/xsd\/archimate/.test(head))
    return byId("archimate");
  // XMI 2.x carrying UML 2.x (OMG namespaces, or the Eclipse UML2 serialisation).
  if (
    /http:\/\/www\.omg\.org\/spec\/XMI\/|http:\/\/schema\.omg\.org\/spec\/XMI\//.test(
      head,
    ) &&
    /\/spec\/UML\/|eclipse\.org\/uml2\//.test(head)
  )
    return byId("uml-xmi");
  if (/<mxfile|<mxGraphModel/.test(head)) return byId("diagram-xml");
  const name = fileName.toLowerCase();
  return codecs.find(
    (codec) =>
      codec.decode && codec.extensions.some((ext) => name.endsWith(`.${ext}`)),
  );
}
