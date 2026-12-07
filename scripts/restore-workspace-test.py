#!/usr/bin/env python3
"""Exercise a logical backup and restore only in the dedicated test Compose project."""
import subprocess, uuid, json, hashlib, os, secrets, sys
from pathlib import Path
container = os.environ.get('SCALENGI_TEST_DATABASE_CONTAINER', 'scalengi-workspace-test-database-1')
if container not in ('scalengi-workspace-test-database-1', 'scalengi-rust-api-test-database-1', 'scalengi-telemetry-test-database-1'):
    raise SystemExit('Only explicitly isolated test containers are permitted')

def sql(database, query):
    return subprocess.check_output(['docker', 'exec', '-i', container, 'psql', '-X', '-v', 'ON_ERROR_STOP=1', '-U', 'scalengi_migrator', '-d', database, '-tA'], input=query.encode()).decode().strip()
with_telemetry = '--core-only' not in sys.argv
(uid, org, cat, category, process_id) = [str(uuid.uuid4()) for _ in range(5)]
try:
    sql('scalengi', f"INSERT INTO accounts(id,email,name) VALUES('{uid}','restore-{uid}@scalengi.invalid','Restauration'); INSERT INTO organizations(id,name,creator_id) VALUES('{org}','Restauration','{uid}'); INSERT INTO memberships VALUES('{org}','{uid}','owner'); INSERT INTO catalogs(org_id,id,owner_id,name) VALUES('{org}','{cat}','{uid}','Catalogue sauvegardé'); INSERT INTO categories(org_id,catalog_id,id,name) VALUES('{org}','{cat}','{category}','Catégorie'); INSERT INTO processes(org_id,catalog_id,id,owner_id,name,category_id,status,version) VALUES('{org}','{cat}','{process_id}','{uid}','Processus sauvegardé','{category}','draft',7); INSERT INTO favorites VALUES('{org}','{uid}','{process_id}'); INSERT INTO audit_events(org_id,actor_id,action,resource_id) VALUES('{org}','{uid}','restore.fixture','{cat}');")
    # Module choices survive the same logical restore as the organization.
    modules=dict(telemetry=False,inventory=True,views=False,feedback=True,cases=False)
    sql('scalengi', f"UPDATE organizations SET modules='{json.dumps(modules)}'::jsonb, responsibility_mode='functions' WHERE id='{org}';")
    # The organization's branding (name and images) is restored with it.
    sql('scalengi', f"INSERT INTO organization_branding(org_id,tool_name,logo,logo_type) VALUES('{org}','Atlas',decode('iVBORw0KGgo=','base64'),'image/png');")
    # Build a valid native graph and receipt; restore must preserve its full structure.
    libraries = json.loads(subprocess.check_output([
        str(Path('.tools/node/bin/node').resolve()) if Path('.tools/node/bin/node').exists() else 'node',
        '--input-type=module', '-e', "import {bundledLibraries} from '@scalengi/modeling/libraries'; console.log(JSON.stringify(bundledLibraries.map(({id,version})=>({id,version}))));"
    ], cwd='services/core-api'))
    nodes = [dict(id='node-a',shapeId='core:activity',label='A',position=dict(x=10,y=20),size=dict(width=140,height=60),properties=dict(application='ERP')), dict(id='node-b',shapeId='core:activity',label='B',position=dict(x=200,y=20),size=dict(width=140,height=60),properties={})]
    edge = dict(id='edge-ab',sourceNodeId='node-a',targetNodeId='node-b',kind='flow',label='',properties={})
    transaction_id = str(uuid.uuid4())
    transaction = dict(protocolVersion=1,id=transaction_id,documentId=process_id,baseRevision=0,mutations=[dict(type='add',kind='node',element=n) for n in nodes]+[dict(type='add',kind='edge',element=edge)])
    encode = lambda v: json.dumps(v,ensure_ascii=False,sort_keys=True,separators=(',',':'))
    quote = lambda v: "'"+v.replace("'", "''")+"'"
    fingerprint = hashlib.sha256(encode(transaction).encode()).hexdigest()
    sql('scalengi', f"INSERT INTO modeling_documents(org_id,id,package_version,libraries,title,revision) VALUES('{org}','{process_id}','0.1.0-alpha.2',{quote(encode(libraries))},'Schéma sauvegardé',1);")
    for ordinal,n in enumerate(nodes):
        sql('scalengi', f"INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,label,position,size,properties) VALUES('{org}','{process_id}','{n['id']}',{ordinal},'node','core:activity','{n['label']}',{quote(encode(n['position']))},{quote(encode(n['size']))},{quote(encode(n['properties']))});")
    sql('scalengi', f"INSERT INTO modeling_elements(org_id,document_id,id,ordinal,kind,type,label,source_id,target_id,properties) VALUES('{org}','{process_id}','edge-ab',0,'edge','flow','','node-a','node-b','{{}}'); INSERT INTO modeling_commits(org_id,document_id,transaction_id,revision,actor_id,fingerprint,payload) VALUES('{org}','{process_id}','{transaction_id}',1,'{uid}','{fingerprint}',{quote(encode(transaction))});")
    # Ephemeral rows can be present in a logical backup. They never renew on restore;
    # expired sessions cannot grant valid authority, and their locks are removed on join.
    editor_id, lease_token = str(uuid.uuid4()), str(uuid.uuid4())
    sql('scalengi', f"INSERT INTO modeling_sessions(org_id,document_id,id,user_id,name,color,expires_at) VALUES('{org}','{process_id}','{editor_id}','{uid}','Restauration','#2563eb',clock_timestamp()-interval '1 second'); INSERT INTO modeling_locks(org_id,document_id,element_id,session_id,token,expires_at) VALUES('{org}','{process_id}','node-a','{editor_id}','{lease_token}',clock_timestamp()-interval '1 second');")
    active_editor, active_token = str(uuid.uuid4()), str(uuid.uuid4())
    sql('scalengi', f"INSERT INTO modeling_sessions(org_id,document_id,id,user_id,name,color,expires_at) VALUES('{org}','{process_id}','{active_editor}','{uid}','Session avant sauvegarde','#9333ea',clock_timestamp()+interval '1 minute'); INSERT INTO modeling_locks(org_id,document_id,element_id,session_id,token,expires_at) VALUES('{org}','{process_id}','node-b','{active_editor}','{active_token}',clock_timestamp()+interval '1 minute');")
    grant_id, import_id = str(uuid.uuid4()), str(uuid.uuid4())
    sql('scalengi', f"INSERT INTO process_permissions(org_id,process_id,id,user_id,permission) VALUES('{org}','{process_id}','{grant_id}','{uid}','edit'); INSERT INTO process_imports(org_id,actor_id,request_id,process_id,fingerprint) VALUES('{org}','{uid}','{import_id}','{process_id}','fixture-fingerprint');")
    version_id, capture_id = str(uuid.uuid4()), str(uuid.uuid4())
    version_snapshot = dict(revision=1, document=dict(schemaVersion=1,id=process_id,title='Schéma sauvegardé',nodes=nodes,edges=[edge]),editable=False,packageVersion='0.1.0-alpha.2',libraries=libraries)
    version_metadata = dict(name='Processus sauvegardé',description='',categoryId=category,status='draft',version=7,catalogId=cat,ownerId=uid)
    sql('scalengi', f"INSERT INTO process_versions(org_id,process_id,id,number,request_id,created_by,fingerprint,status,state_version,document_revision,process_version,snapshot,metadata) VALUES('{org}','{process_id}','{version_id}',1,'{capture_id}','{uid}','fixture-version','published',4,1,7,{quote(encode(version_snapshot))},{quote(encode(version_metadata))});")
    for sequence, action, old_status, new_status in [(1,'capture',None,'draft'),(2,'submit','draft','review'),(3,'approve','review','approved'),(4,'publish','approved','published')]:
        previous_status='NULL' if old_status is None else quote(old_status)
        sql('scalengi', f"INSERT INTO process_version_events(org_id,process_id,version_id,sequence,actor_id,action,from_status,to_status) VALUES('{org}','{process_id}','{version_id}',{sequence},'{uid}','{action}',{previous_status},'{new_status}');")
    assignments = [dict(elementId='node-a',type='executor',subjectType='user',subjectId=uid,label='Restauration',inheritedFrom=None)]
    sql('scalengi', f"INSERT INTO modeling_responsibility_heads VALUES('{org}','{process_id}',3); INSERT INTO modeling_responsibilities VALUES('{org}','{process_id}','node-a','executor','user','{uid}','{uid}',NULL); UPDATE process_versions SET responsibility_revision=3,responsibilities={quote(encode(assignments))} WHERE org_id='{org}' AND id='{version_id}';")
    links = [dict(elementId='node-a', targetType='process', targetId=process_id)]
    restore_id = str(uuid.uuid4())
    result = dict(documentRevision=1,processVersion=7,responsibilityRevision=3,linkRevision=4,backupVersionId=version_id)
    sql('scalengi', f"INSERT INTO modeling_link_heads VALUES('{org}','{process_id}',4); INSERT INTO modeling_process_links VALUES('{org}','{process_id}','node-a','process','{process_id}','{process_id}',NULL); UPDATE process_versions SET link_revision=4,links={quote(encode(links))} WHERE org_id='{org}' AND id='{version_id}'; INSERT INTO process_version_restores(org_id,process_id,request_id,version_id,backup_version_id,actor_id,fingerprint,reason,result) VALUES('{org}','{process_id}','{restore_id}','{version_id}','{version_id}','{uid}','fixture-restore','Recette de conservation',{quote(encode(result))});")
    steps = [dict(name='Métier',validators=[dict(subjectType='user',subjectId=uid)])]
    share_id = str(uuid.uuid4())
    token_hash = hashlib.sha256(uuid.uuid4().bytes).hexdigest()
    sql('scalengi', f"INSERT INTO catalog_validation(org_id,catalog_id,enabled,steps,revision) SELECT org_id,catalog_id,true,{quote(encode(steps))},2 FROM processes WHERE org_id='{org}' AND id='{process_id}'; INSERT INTO process_reviews VALUES('{org}','{process_id}','{version_id}',1,1,{quote(encode(steps))}); INSERT INTO process_review_decisions(org_id,process_id,version_id,round,stage,actor_id,action,reason) VALUES('{org}','{process_id}','{version_id}',1,0,'{uid}','approve','Accord'); INSERT INTO process_public_shares(org_id,process_id,id,version_id,token_hash,created_by,expires_at,revoked_at) VALUES('{org}','{process_id}','{share_id}','{version_id}','{token_hash}','{uid}',now()+interval '1 day',now());")
    paths_tables = ['catalog_validation','process_reviews','process_review_decisions','process_public_shares']
    active_share = str(uuid.uuid4())
    sql('scalengi', f"INSERT INTO process_public_shares(org_id,process_id,id,version_id,token_hash,created_by,expires_at) VALUES('{org}','{process_id}','{active_share}','{version_id}','{hashlib.sha256(uuid.uuid4().bytes).hexdigest()}','{uid}',now()+interval '1 day');")
    paths_original = {table:sql('scalengi', f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") for table in paths_tables}
    links_original = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(l)) FROM modeling_process_links l WHERE org_id='{org}';")
    restores_original = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(r)) FROM process_version_restores r WHERE org_id='{org}';")
    assignments_original = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(r)) FROM modeling_responsibilities r WHERE org_id='{org}';")
    version_original = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(v) ORDER BY number) FROM process_versions v WHERE org_id='{org}';")
    events_original = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(e) ORDER BY sequence) FROM process_version_events e WHERE org_id='{org}';")
    original = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM modeling_elements e WHERE org_id='{org}';")
    receipt = sql('scalengi', f"SELECT jsonb_agg(to_jsonb(c) ORDER BY revision) FROM modeling_commits c WHERE org_id='{org}';")
    # Shared inventory and report intent must survive a logical restore with their identities.
    inventory_id, object_id, target_object_id, attribute_id, relation_attribute_id, recipe_id = [str(uuid.uuid4()) for _ in range(6)]
    numeric_attribute_id=str(uuid.uuid4())
    inventory_attributes=[dict(id=numeric_attribute_id,key='score',label='Score',type='number',required=False),dict(id=attribute_id,key='title',label='Titre',type='text',required=True),dict(id=relation_attribute_id,key='support',label='Support',type='relation',required=False,relationInventoryId=inventory_id,relationCardinality='single')]
    recipe=dict(schemaVersion=1,name='Rapport restauré',viewType='collaborator-journey',display=dict(preset='automatic',bindings={},scoreMax=5),query=dict(inventoryId=inventory_id,selection=dict(kind='selected',objectIds=[object_id],includeDescendants=False),search='',match='all',conditions=[]))
    sql('scalengi', f"INSERT INTO inventory_definitions(org_id,id,name,description,icon,color,attributes,version) VALUES('{org}','{inventory_id}','Applications','','boxes','#2563eb',{quote(encode(inventory_attributes))},3); INSERT INTO inventory_objects(org_id,inventory_id,id,values,version) VALUES('{org}','{inventory_id}','{object_id}','{{\"title\":\"ERP restauré\"}}',5); INSERT INTO saved_reports(org_id,id,owner_id,inventory_id,recipe,visibility,version) VALUES('{org}','{recipe_id}','{uid}','{inventory_id}',{quote(encode(recipe))},'private',2);")
    sql('scalengi', f"INSERT INTO inventory_objects(org_id,inventory_id,id,values) VALUES('{org}','{inventory_id}','{target_object_id}','{{\"title\":\"Support restauré\"}}'); UPDATE inventory_objects SET values=values||jsonb_build_object('support','{target_object_id}') WHERE org_id='{org}' AND id='{object_id}'; INSERT INTO inventory_relation_types VALUES('{org}','{inventory_id}','{relation_attribute_id}','{inventory_id}'); INSERT INTO inventory_relations VALUES('{org}','{inventory_id}','{object_id}','{relation_attribute_id}','{inventory_id}','{target_object_id}');")
    # Preserve the complete initial schema alongside an administrator's custom inventory.
    preset=json.loads(Path('config/metamodels/enterprise-v4.json').read_text())
    for definition in preset['definitions']:
        sql('scalengi',f"INSERT INTO inventory_definitions(org_id,id,name,description,icon,color,attributes) VALUES('{org}','{definition['id']}',{quote(definition['name']+' · modèle initial')},{quote(definition['description'])},{quote(definition['icon'])},{quote(definition['color'])},{quote(encode(definition['attributes']))});")
    for definition in preset['definitions']:
        for attribute in definition['attributes']:
            if attribute['type']=='relation':
                sql('scalengi',f"INSERT INTO inventory_relation_types VALUES('{org}','{definition['id']}','{attribute['id']}','{attribute['relationInventoryId']}');")
    inventory_tables=['inventory_definitions','inventory_objects','inventory_relation_types','inventory_relations','saved_reports','inventory_list_views']
    inventory_original={table:sql('scalengi',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") for table in inventory_tables}
    if with_telemetry:
        # Business variable identity, current value, quality and observation time are durable too.
        variable_id, variable_event_id = str(uuid.uuid4()), str(uuid.uuid4())
        sql('scalengi', f"INSERT INTO variable_definitions(org_id,id,owner_id,name,description,unit,visibility,fresh_for_seconds,version) VALUES('{org}','{variable_id}','{uid}','Taux restauré','','%','private',3600,3); INSERT INTO variable_current(org_id,variable_id,event_id,value,quality,observed_at,definition_version,version) VALUES('{org}','{variable_id}','{variable_event_id}',0,'uncertain','2026-10-13T12:00:00Z',3,7);")
        element_binding_id, inventory_binding_id = str(uuid.uuid4()), str(uuid.uuid4())
        sql('scalengi', f"INSERT INTO variable_element_bindings(org_id,id,process_id,element_id,variable_id) VALUES('{org}','{element_binding_id}','{process_id}','node-a','{variable_id}'); INSERT INTO variable_inventory_bindings(org_id,id,inventory_id,object_id,attribute_id,variable_id) VALUES('{org}','{inventory_binding_id}','{inventory_id}','{object_id}','{numeric_attribute_id}','{variable_id}');")
        ingestion_key=str(uuid.uuid4())
        ingestion_secret='sgi_'+ingestion_key.replace('-','')+'_'+secrets.token_hex(32)
        key_hash=hashlib.sha256(ingestion_secret.encode()).hexdigest()
        ingestion_receipt=dict(requestId=str(uuid.uuid4()),receivedAt='2026-10-15T00:00:00Z',accepted=1,unchanged=0,older=0,duplicate=False)
        sql('scalengi',f"INSERT INTO telemetry_ingestion_keys(org_id,id,created_by,name,token_hash,expires_at) VALUES('{org}','{ingestion_key}','{uid}','Connecteur sauvegardé','{key_hash}',clock_timestamp()+interval '90 days'); INSERT INTO telemetry_ingestion_scopes VALUES('{org}','{ingestion_key}','{variable_id}'); INSERT INTO telemetry_ingestion_key_usage(org_id,key_id,accepted,last_received_at) VALUES('{org}','{ingestion_key}',1,clock_timestamp()); INSERT INTO telemetry_ingestion_usage(org_id,requests,samples,receipt_count) VALUES('{org}',1,1,1); INSERT INTO telemetry_ingestion_receipts(org_id,key_id,request_id,fingerprint,response,expires_at) VALUES('{org}','{ingestion_key}','{ingestion_receipt['requestId']}','{'a'*64}',{quote(encode(ingestion_receipt))},clock_timestamp()+interval '24 hours');")
        assert sql('scalengi',f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{org}',true); SELECT set_config('app.ingestion_key_id','{ingestion_key}',true); SELECT set_config('app.ingestion_hash','{key_hash}',true); SELECT ingestion_org_allowed('{org}'); ROLLBACK;").splitlines()[-2]=='t'
        ingestion_tables=['telemetry_ingestion_keys','telemetry_ingestion_scopes','telemetry_ingestion_key_usage','telemetry_ingestion_usage','telemetry_ingestion_receipts']
        ingestion_original={table:sql('scalengi',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") for table in ingestion_tables}
    # Case position, immutable route and accepted command receipt must travel together.
    case_id, case_request_id = str(uuid.uuid4()), str(uuid.uuid4())
    case_model=dict(revision=1,nodes=[dict(id='node-a',label='Départ',nextIds=['node-b']),dict(id='node-b',label='Fin',nextIds=[])],initialIds=['node-a'])
    case_response=dict(id=case_id,processId=process_id,reference='CMD-RESTORE',modelRevision=1,elementId='node-a',status='active',version=1,createdAt='2026-10-15T00:00:00Z',enteredAt='2026-10-15T00:00:00Z',updatedAt='2026-10-15T00:00:00Z',closedAt=None)
    sql('scalengi',f"INSERT INTO case_models(org_id,process_id,revision,model) VALUES('{org}','{process_id}',1,{quote(encode(case_model))}); INSERT INTO business_cases(org_id,process_id,id,reference,model_revision,element_id,status,version,created_at,entered_at,updated_at) VALUES('{org}','{process_id}','{case_id}','CMD-RESTORE',1,'node-a','active',1,'2026-10-15T00:00:00Z','2026-10-15T00:00:00Z','2026-10-15T00:00:00Z'); INSERT INTO case_events(org_id,process_id,case_id,sequence,request_id,actor_id,kind,to_element_id,comment,deviated,occurred_at,fingerprint,response) VALUES('{org}','{process_id}','{case_id}',1,'{case_request_id}','{uid}','start','node-a','Ouverture avant sauvegarde',false,'2026-10-15T00:00:00Z','{'b'*64}',{quote(encode(case_response))});")
    case_tables=['case_models','business_cases','case_events']
    case_original={table:sql('scalengi',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") for table in case_tables}
    if with_telemetry:
        # Preserve actual historical samples, nullable lost metadata and closed associations through pg_dump.
        sql('scalengi', f"INSERT INTO telemetry_history_heads(org_id,last_sequence,observation_count) VALUES('{org}',2,2); INSERT INTO variable_observations(org_id,variable_id,event_id,sequence,value,quality,observed_at,definition_version,origin) VALUES('{org}','{variable_id}','{variable_event_id}',1,0,'uncertain','2026-10-13T12:00:00Z',3,'manual');")
        unknown_event_id=str(uuid.uuid4())
        sql('scalengi', f"INSERT INTO variable_definition_history(org_id,variable_id,version,definition) VALUES('{org}','{variable_id}',2,NULL); INSERT INTO variable_observations(org_id,variable_id,event_id,sequence,value,quality,observed_at,definition_version,origin) VALUES('{org}','{variable_id}','{unknown_event_id}',2,-1,'good','2026-10-13T11:59:59Z',2,'baseline'); DELETE FROM variable_element_bindings WHERE org_id='{org}' AND id='{element_binding_id}'; INSERT INTO variable_element_bindings(org_id,id,process_id,element_id,variable_id) VALUES('{org}','{element_binding_id}','{process_id}','node-a','{variable_id}');")
        sql('scalengi',f"INSERT INTO telemetry_archive_progress(org_id,last_sequence,last_attempt_at) VALUES('{org}',1,clock_timestamp()); INSERT INTO telemetry_archive_erasures(org_id,variable_id) VALUES('{org}','{uuid.uuid4()}');")
        sink_original=sql('scalengi',"SELECT jsonb_agg(to_jsonb(t)) FROM telemetry_archive_sink t;")
        variable_tables=['variable_definitions','variable_current','variable_element_bindings','variable_inventory_bindings','telemetry_history_heads','variable_definition_history','variable_observations','variable_binding_history','telemetry_archive_progress','telemetry_archive_erasures']
        variable_original={table:sql('scalengi',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") for table in variable_tables}
    # Discussions, votes, retry receipts and v2 Feedback report intent restore together.
    feedback_id, reply_id, feedback_report_id = (str(uuid.uuid4()) for _ in range(3))
    feedback_recipe=dict(schemaVersion=2,source='feedback',viewType='verbatim-cloud',name='Terrain restauré',query=dict(processId=process_id,status='all',featured='false',archived='false',globalOnly='false',search='',includeReplies=True))
    sql('scalengi',f"BEGIN; INSERT INTO feedback_threads(org_id,id,process_id,element_id,element_label,status,highlighted,version) VALUES('{org}','{feedback_id}','{process_id}','node-a','A','in_review',true,3); INSERT INTO feedback_messages(org_id,id,thread_id,process_id,parent_id,author_id,author_name,content,fingerprint) VALUES('{org}','{feedback_id}','{feedback_id}','{process_id}',NULL,'{uid}','Auteur conservé','Retour sauvegardé','{'c'*64}'),('{org}','{reply_id}','{feedback_id}','{process_id}','{feedback_id}',NULL,'Auteur supprimé','Réponse conservée','{'d'*64}'); INSERT INTO feedback_votes VALUES('{org}','{feedback_id}','{uid}',1); INSERT INTO feedback_requests(org_id,id,process_id,thread_id,actor_id,fingerprint) VALUES('{org}','{feedback_id}','{process_id}','{feedback_id}','{uid}','{'c'*64}'); INSERT INTO saved_reports(org_id,id,owner_id,inventory_id,source_kind,recipe,visibility,version) VALUES('{org}','{feedback_report_id}','{uid}',NULL,'feedback',{quote(encode(feedback_recipe))},'organization',2); COMMIT;")
    feedback_tables=['feedback_threads','feedback_messages','feedback_votes','feedback_requests']
    feedback_original={table:sql('scalengi',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") for table in feedback_tables}
    inventory_original['saved_reports']=sql('scalengi',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM saved_reports t WHERE org_id='{org}';")
    dump = subprocess.check_output(['docker', 'exec', container, 'pg_dump', '-U', 'scalengi_migrator', '-d', 'scalengi', '--format=custom'])
    sql('postgres', 'CREATE DATABASE scalengi_restore_test;')
    subprocess.run(['docker', 'exec', '-i', container, 'pg_restore', '-U', 'scalengi_migrator', '-d', 'scalengi_restore_test', '--exit-on-error'], input=dump, check=True)
    for (table, key) in [('catalogs', 'id'), ('categories', 'id'), ('processes', 'id'), ('favorites', 'process_id')]:
        restored = sql('scalengi_restore_test', f"SELECT count(*) FROM {table} WHERE org_id='{org}';")
        assert restored == '1', (table, restored)
    assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.user_id','{uid}',true); SELECT set_config('app.org_id','{org}',true); SELECT name FROM catalogs WHERE id='{cat}'; ROLLBACK;").splitlines()[-2] == 'Catalogue sauvegardé'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('catalogs','categories','processes') AND relrowsecurity;") == '3'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version IN ('001','002');") == '2'
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(e) ORDER BY id) FROM modeling_elements e WHERE org_id='{org}';") == original
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(c) ORDER BY revision) FROM modeling_commits c WHERE org_id='{org}';") == receipt
    assert sql('scalengi_restore_test', f"SELECT revision FROM modeling_documents WHERE org_id='{org}' AND id='{process_id}';") == '1'
    assert sql('scalengi_restore_test', f"SELECT package_version FROM modeling_documents WHERE org_id='{org}' AND id='{process_id}';") == '0.1.0-alpha.2'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='003';") == '1'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('modeling_documents','modeling_elements','modeling_commits') AND relrowsecurity AND relforcerowsecurity;") == '3'
    assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM modeling_elements WHERE document_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='004';") == '1'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='005';") == '1'
    assert sql('scalengi_restore_test', f"SELECT version FROM processes WHERE org_id='{org}' AND id='{process_id}';") == '7'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('modeling_sessions','modeling_locks') AND relrowsecurity AND relforcerowsecurity;") == '2'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='006';") == '1'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('process_permissions','process_imports') AND relrowsecurity AND relforcerowsecurity;") == '2'
    assert sql('scalengi_restore_test', f"SELECT permission FROM process_permissions WHERE org_id='{org}' AND id='{grant_id}';") == 'edit'
    assert sql('scalengi_restore_test', f"SELECT fingerprint FROM process_imports WHERE org_id='{org}' AND request_id='{import_id}';") == 'fixture-fingerprint'
    for table in ['process_permissions', 'process_imports']:
        assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM {table} WHERE process_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{org}',true); SELECT scalengi_can_read_process('{org}','{process_id}','{uid}'); ROLLBACK;").splitlines()[-2] == 't'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='007';") == '1'
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(v) ORDER BY number) FROM process_versions v WHERE org_id='{org}';") == version_original
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(e) ORDER BY sequence) FROM process_version_events e WHERE org_id='{org}';") == events_original
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('process_versions','process_version_events') AND relrowsecurity AND relforcerowsecurity;") == '2'
    for table in ['process_versions','process_version_events']:
        assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM {table} WHERE process_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='008';") == '1'
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(r)) FROM modeling_responsibilities r WHERE org_id='{org}';") == assignments_original
    assert sql('scalengi_restore_test', f"SELECT revision FROM modeling_responsibility_heads WHERE org_id='{org}' AND process_id='{process_id}';") == '3'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('modeling_responsibilities','modeling_responsibility_heads') AND relrowsecurity AND relforcerowsecurity;") == '2'
    for table in ['modeling_responsibilities','modeling_responsibility_heads']:
        assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM {table} WHERE process_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='009';") == '1'
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(l)) FROM modeling_process_links l WHERE org_id='{org}';") == links_original
    assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(r)) FROM process_version_restores r WHERE org_id='{org}';") == restores_original
    assert sql('scalengi_restore_test', f"SELECT revision FROM modeling_link_heads WHERE org_id='{org}' AND process_id='{process_id}';") == '4'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('modeling_link_heads','modeling_process_links','process_version_restores') AND relrowsecurity AND relforcerowsecurity;") == '3'
    for table in ['modeling_link_heads','modeling_process_links','process_version_restores']:
        assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM {table} WHERE process_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='010';") == '1'
    for table in paths_tables:
        assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") == paths_original[table]
        assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM {table} WHERE process_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM schema_migrations WHERE version='011';") == '1'
    for table in inventory_tables:
        assert sql('scalengi_restore_test',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") == inventory_original[table]
        assert sql('scalengi_restore_test',f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT set_config('app.user_id','{uid}',true); SELECT count(*) FROM {table}; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('inventory_definitions','inventory_objects','inventory_relation_types','inventory_relations','saved_reports') AND relrowsecurity AND relforcerowsecurity;") == '5'
    if with_telemetry:
        assert sql('scalengi_restore_test', "SELECT count(*) FROM extension_migrations WHERE version='012';") == '1'
        for table in variable_tables:
            assert sql('scalengi_restore_test',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';") == variable_original[table]
            assert sql('scalengi_restore_test',f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT set_config('app.user_id','{uid}',true); SELECT count(*) FROM {table}; ROLLBACK;").splitlines()[-2] == '0'
        assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('variable_definitions','variable_current') AND relrowsecurity AND relforcerowsecurity;") == '2'
        assert sql('scalengi_restore_test', "SELECT count(*) FROM extension_migrations WHERE version='017';") == '1'
        assert sql('scalengi_restore_test',"SELECT jsonb_agg(to_jsonb(t)) FROM telemetry_archive_sink t;")==sink_original
        sql('scalengi_restore_test',Path('services/core-api/tools/invalidate-archive-after-restore.sql').read_text())
        assert sql('scalengi_restore_test','SELECT count(*) FROM telemetry_archive_progress;')=='0'
        assert sql('scalengi_restore_test','SELECT count(*) FROM telemetry_archive_sink;')=='0'
        assert sql('scalengi_restore_test', f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM variable_observations t WHERE org_id='{org}';")==variable_original['variable_observations']
        assert sql('scalengi_restore_test', "SELECT count(*) FROM extension_migrations WHERE version='018';") == '1'

        assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('telemetry_history_heads','variable_definition_history','variable_observations','variable_binding_history') AND relrowsecurity AND relforcerowsecurity;") == '4'
        assert sql('scalengi_restore_test', "SELECT count(*) FROM extension_migrations WHERE version='013';") == '1'
        assert sql('scalengi_restore_test', "SELECT count(*) FROM pg_class WHERE relname IN ('variable_element_bindings','variable_inventory_bindings') AND relrowsecurity AND relforcerowsecurity;") == '2'
        assert sql('scalengi_restore_test',"SELECT count(*) FROM extension_migrations WHERE version='014';")=='1'
        assert sql('scalengi_restore_test',"SELECT count(*) FROM pg_class WHERE relname IN ('telemetry_ingestion_keys','telemetry_ingestion_scopes','telemetry_ingestion_key_usage','telemetry_ingestion_usage','telemetry_ingestion_receipts') AND relrowsecurity AND relforcerowsecurity;")=='5'
        for table in ingestion_tables:
            assert sql('scalengi_restore_test',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';")==ingestion_original[table]
            assert sql('scalengi_restore_test',f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT set_config('app.user_id','{uid}',true); SELECT count(*) FROM {table}; ROLLBACK;").splitlines()[-2]=='0'
    assert sql('scalengi_restore_test',"SELECT count(*) FROM schema_migrations WHERE version='015';")=='1'
    assert sql('scalengi_restore_test',"SELECT count(*) FROM pg_class WHERE relname IN ('case_models','business_cases','case_events') AND relrowsecurity AND relforcerowsecurity;")=='3'
    for table in case_tables:
        assert sql('scalengi_restore_test',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';")==case_original[table]
        assert sql('scalengi_restore_test',f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT set_config('app.user_id','{uid}',true); SELECT count(*) FROM {table}; ROLLBACK;").splitlines()[-2]=='0'
    if with_telemetry:
        sql('scalengi_restore_test',Path('services/core-api/tools/invalidate-ingestion-after-restore.sql').read_text())
        assert sql('scalengi_restore_test',f"SELECT count(*) FROM telemetry_ingestion_keys WHERE id='{ingestion_key}' AND revoked_at IS NOT NULL AND version=2 AND token_hash='{key_hash}';")=='1'
        assert sql('scalengi_restore_test',f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{org}',true); SELECT set_config('app.ingestion_key_id','{ingestion_key}',true); SELECT set_config('app.ingestion_hash','{key_hash}',true); SELECT ingestion_org_allowed('{org}'); ROLLBACK;").splitlines()[-2]=='f'
    # A logical restore must not resurrect previously revoked bearer links.
    assert sql('scalengi_restore_test', f"SELECT count(*) FROM process_public_shares WHERE id='{share_id}' AND revoked_at IS NOT NULL;") == '1'
    # Revoke every restored token: a backup can predate a later revocation.
    sql('scalengi_restore_test', 'UPDATE process_public_shares SET revoked_at=COALESCE(revoked_at,clock_timestamp());')
    assert sql('scalengi_restore_test', f"SELECT count(*) FROM process_public_shares WHERE id='{active_share}' AND revoked_at IS NULL;") == '0'
    # Operator restore invalidates all editor leases before reopening traffic.
    assert sql('scalengi_restore_test', f"SELECT count(*) FROM modeling_sessions WHERE document_id='{process_id}' AND expires_at>clock_timestamp();") == '1'
    sql('scalengi_restore_test', 'DELETE FROM modeling_sessions;')
    assert sql('scalengi_restore_test', f"SELECT count(*) FROM modeling_sessions WHERE document_id='{process_id}' AND expires_at>clock_timestamp();") == '0'
    assert sql('scalengi_restore_test', f"SELECT count(*) FROM modeling_locks WHERE document_id='{process_id}' AND expires_at>clock_timestamp();") == '0'
    assert sql('scalengi_restore_test', f"SET ROLE scalengi_app; BEGIN; SELECT set_config('app.org_id','{uuid.uuid4()}',true); SELECT count(*) FROM modeling_sessions WHERE document_id='{process_id}'; ROLLBACK;").splitlines()[-2] == '0'
    assert sql('scalengi_restore_test',"SELECT count(*) FROM schema_migrations WHERE version='016';")=='1'
    assert sql('scalengi_restore_test',"SELECT count(*) FROM pg_class WHERE relname IN ('feedback_threads','feedback_messages','feedback_votes','feedback_requests') AND relrowsecurity AND relforcerowsecurity;")=='4'
    for table in feedback_tables:
        assert sql('scalengi_restore_test',f"SELECT jsonb_agg(to_jsonb(t) ORDER BY to_jsonb(t)::text) FROM {table} t WHERE org_id='{org}';")==feedback_original[table],table
    assert sql('scalengi_restore_test',f"SELECT recipe FROM saved_reports WHERE org_id='{org}' AND id='{feedback_report_id}';")==sql('scalengi',f"SELECT recipe FROM saved_reports WHERE org_id='{org}' AND id='{feedback_report_id}';")
    assert json.loads(sql('scalengi_restore_test', f"SELECT modules FROM organizations WHERE id='{org}';"))==modules
    # The responsibility mode is an organization setting restored with it.
    assert sql('scalengi_restore_test', f"SELECT responsibility_mode FROM organizations WHERE id='{org}';")=='functions'
    assert sql('scalengi_restore_test', f"SELECT tool_name||':'||logo_type||':'||encode(logo,'base64') FROM organization_branding WHERE org_id='{org}';")=='Atlas:image/png:iVBORw0KGgo='
    print('Backup/restore verified: Core IDs, documents, versions, permissions, links, inventories, reports, cases, feedback and invalidation of restored sessions/public shares; forced RLS in an isolated database')
    if with_telemetry:
        print('Telemetry restore verified: observations, bindings, producer receipts and revocation, archive invalidation')
finally:
    sql('postgres', 'DROP DATABASE IF EXISTS scalengi_restore_test;')
    for table in ['organization_branding','case_models','telemetry_ingestion_receipts','telemetry_ingestion_scopes','telemetry_ingestion_key_usage','telemetry_ingestion_usage','telemetry_ingestion_keys','variable_current','variable_definitions','saved_reports','inventory_relations','inventory_relation_types','inventory_objects','inventory_definitions','process_public_shares','process_review_decisions','process_reviews','category_validation','catalog_validation','process_version_restores', 'modeling_process_links', 'modeling_link_heads', 'modeling_responsibilities', 'modeling_responsibility_heads', 'process_version_events', 'process_versions', 'audit_events', 'favorites', 'processes', 'catalog_permissions', 'categories', 'catalogs', 'role_members', 'business_roles', 'memberships', 'organizations']:
        if not with_telemetry and (table.startswith('telemetry_') or table.startswith('variable_')):
            continue
        sql('scalengi', f"DELETE FROM {table} WHERE {('id' if table == 'organizations' else 'org_id')}='{org}';")
    if with_telemetry:
        sql('scalengi', f"DELETE FROM telemetry_archive_erasures WHERE org_id='{org}'; DELETE FROM telemetry_archive_progress WHERE org_id='{org}'; DELETE FROM accounts WHERE id='{uid}';")
    if not with_telemetry:
        sql('scalengi', f"DELETE FROM accounts WHERE id='{uid}';")
