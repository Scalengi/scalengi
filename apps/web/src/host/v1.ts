/**
 * Host contract, version 1 (ADR 0031): everything the interface of an extension may use
 * from the Scalengi shell. Published as the stable module `/host/v1/scalengi.js`, next
 * to `/host/v1/react.js`, so that an extension loaded at run time shares the React
 * instance and the components of the shell instead of carrying its own.
 *
 * Only `export { … } from` lines: the build lists them to generate the module, and
 * `tests/host-contract.test.ts` keeps this file and the generated module in step.
 * Removing or changing an export breaks deployed extensions: add, never repurpose.
 */
export {
  Button,
  Confirm,
  Empty,
  ErrorNotice,
  Field,
  Form,
  Loading,
  Modal,
  PageHeader,
} from "../shared/ui.js";
export { registerMessages } from "../shared/api.js";
export { useCan } from "../shared/access.js";
export { useLocale, useLocalize } from "../shared/i18n/public.js";
export { KeyedStore } from "../shared/keyed-store.js";
export {
  ListPagination,
  ListSearch,
  useListQuery,
} from "../shared/list-controls.js";
export { useOrganizationModules } from "../shared/modules.js";
export { HostSlot } from "../shared/package-ui.js";
export {
  PropertyAddButton,
  PropertyCombobox,
  PropertyList,
  PropertyRemoveButton,
  PropertyRow,
  useAnchoredPropertyMenu,
} from "../shared/property-controls/public.js";
export {
  sameResource,
  useMutation,
  useResource,
} from "../shared/use-resource.js";
export { useWorkspaceModeBlock } from "../shared/workspace-mode/public.js";
export type { ApiClient, Schema } from "../shared/api.js";
export type * from "../extensions/contract.js";
