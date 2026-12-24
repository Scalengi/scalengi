-- Scope of an inventory in a catalog (backlog #77).
-- catalogs.inventory_ids keeps the list of allowed inventories (NULL: every inventory). A
-- row here refines one of them: only the objects of a shared list view, and/or a list open
-- to the members of the catalog. Without a row the whole inventory is allowed, as before.
-- list_view_id has no foreign key on purpose: a view that disappears with its owner must
-- leave a scope that matches nothing, never one that opens the whole inventory.
BEGIN;
SET LOCAL client_min_messages = warning;

CREATE TABLE public.catalog_inventory_scopes (
    org_id uuid NOT NULL,
    catalog_id uuid NOT NULL,
    inventory_id uuid NOT NULL,
    list_view_id uuid,
    browsable boolean DEFAULT false NOT NULL,
    CONSTRAINT catalog_inventory_scopes_pkey PRIMARY KEY (org_id, catalog_id, inventory_id),
    CONSTRAINT catalog_inventory_scopes_catalog_fkey FOREIGN KEY (org_id, catalog_id) REFERENCES public.catalogs(org_id, id) ON DELETE CASCADE,
    CONSTRAINT catalog_inventory_scopes_inventory_fkey FOREIGN KEY (org_id, inventory_id) REFERENCES public.inventory_definitions(org_id, id) ON DELETE CASCADE
);
CREATE INDEX catalog_inventory_scopes_inventory_idx ON public.catalog_inventory_scopes (org_id, inventory_id);
ALTER TABLE public.catalog_inventory_scopes ENABLE ROW LEVEL SECURITY;
ALTER TABLE ONLY public.catalog_inventory_scopes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON public.catalog_inventory_scopes USING ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid)) WITH CHECK ((org_id = (NULLIF(current_setting('app.org_id'::text, true), ''::text))::uuid));
GRANT SELECT,INSERT,DELETE,UPDATE ON TABLE public.catalog_inventory_scopes TO scalengi_app;

INSERT INTO public.schema_migrations(version) VALUES ('016');
COMMIT;
