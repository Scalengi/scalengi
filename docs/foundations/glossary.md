# Interface glossary

One term per notion in each interface language (ADR 0033). Read it before you add or
change a text in `apps/web/src/shared/i18n/messages`; add a line here when a screen
introduces a new notion. French is the source language of the catalogs.

## Diagrams and catalogs

| French (source)        | English           | Spanish           | German             | Notes                                                                              |
| ---------------------- | ----------------- | ----------------- | ------------------ | ---------------------------------------------------------------------------------- |
| schéma                 | diagram           | diagrama          | Diagramm           | Never _esquema_ or _Schema_. API identifiers keep `process`.                       |
| sous-schéma            | sub-diagram       | subdiagrama       | Unterdiagramm      |                                                                                    |
| sous-processus         | sub-process       | subproceso        | Teilprozess        | With a hyphen in English.                                                          |
| catalogue              | catalog           | catálogo          | Katalog            | American spelling in the interface.                                                |
| catégorie              | category          | categoría         | Kategorie          |                                                                                    |
| niveau                 | level             | nivel             | Ebene              |                                                                                    |
| bibliothèque           | library           | biblioteca        | Bibliothek         | Family of shapes: BPMN, ArchiMate, C4…                                             |
| canevas                | canvas            | lienzo            | Zeichenfläche      |                                                                                    |
| élément                | element           | elemento          | Element            | Shape or link of a diagram.                                                        |
| fiche                  | record            | ficha             | Steckbrief         | Panel that describes a diagram or an object.                                       |
| lien                   | link              | vínculo           | Verknüpfung        | From an element to a diagram, an object or a web page.                             |
| lien public            | public link       | enlace público    | öffentlicher Link  | A URL: _enlace_ in Spanish, _Link_ in German. An external link is _externer Link_. |
| aide à la modélisation | modeling guidance | ayuda al modelado | Modellierungshilfe |                                                                                    |

## Versions and approval

| French (source)       | English           | Spanish                | German            | Notes                                                              |
| --------------------- | ----------------- | ---------------------- | ----------------- | ------------------------------------------------------------------ |
| brouillon             | draft             | borrador               | Entwurf           |                                                                    |
| publié                | published         | publicado              | veröffentlicht    |                                                                    |
| version en vigueur    | version in force  | versión vigente        | gültige Version   | The published version people read.                                 |
| circuit de validation | approval workflow | circuito de validación | Freigabe-Workflow | Never _circuit_ or _flow_ in English.                              |
| étape                 | step              | etapa                  | Schritt           | Step of a workflow. A step of a presentation is _paso_ in Spanish. |
| valideur              | approver          | validador              | Freigeber         | Never _validateur_ in French or _validator_ in English.            |
| suppléant, secours    | backup            | suplente               | Stellvertretung   | Decides when no approver can.                                      |
| valider               | approve           | validar                | freigeben         | Publishing is a separate word: _veröffentlichen_ in German.        |
| en validation         | in approval       | en validación          | in Freigabe       |                                                                    |
| renvoyer              | send back         | devolver               | zurückweisen      |                                                                    |

## People and rights

| French (source)   | English             | Spanish              | German                 | Notes                                                                          |
| ----------------- | ------------------- | -------------------- | ---------------------- | ------------------------------------------------------------------------------ |
| instance          | instance            | instancia            | Instanz                | One installation of Scalengi.                                                  |
| organisation      | organization        | organización         | Organisation           |                                                                                |
| rôle d’accès      | access role         | rol de acceso        | Zugriffsrolle          | Sets which kinds of action a person can take.                                  |
| Propriétaire      | Owner               | Propietario          | Eigentümer             |                                                                                |
| Administrateur    | Administrator       | Administrador        | Administrator          |                                                                                |
| Membre            | Member              | Miembro              | Mitglied               |                                                                                |
| Lecteur           | Viewer              | Lector               | Betrachter             | Also the people who read what is published: never _reader_ in English.         |
| gestionnaire      | manager             | gestor               | Verwalter              | Person who manages a catalog.                                                  |
| droit, permission | permission          | permiso              | Berechtigung           |                                                                                |
| fonction (métier) | (business) function | función (de negocio) | Funktion, Fachfunktion | A position held by people, such as Quality manager. Not a business capability. |
| responsabilité    | responsibility      | responsabilidad      | Verantwortlichkeit     | RACI.                                                                          |
| Responsable (R)   | Responsible         | Responsable          | Durchführend           | RACI letters stay R, A, C, I in every language.                                |
| Approbateur (A)   | Accountable         | Aprobador            | Rechenschaftspflichtig | Not _Approver_ in English: that word belongs to the approval workflow.         |
| Consulté (C)      | Consulted           | Consultado           | Konsultiert            |                                                                                |
| Informé (I)       | Informed            | Informado            | Informiert             |                                                                                |

## Inventories and data

| French (source) | English      | Spanish      | German       | Notes                                               |
| --------------- | ------------ | ------------ | ------------ | --------------------------------------------------- |
| référentiel     | repository   | repositorio  | Repository   | All the inventories of an organization.             |
| inventaire      | inventory    | inventario   | Inventar     | One list of objects of the same type.               |
| objet           | object       | objeto       | Objekt       |                                                     |
| attribut        | attribute    | atributo     | Attribut     |                                                     |
| relation        | relation     | relación     | Beziehung    | Between two objects.                                |
| métamodèle      | metamodel    | metamodelo   | Metamodell   |                                                     |
| couche          | layer        | capa         | Schicht      | Of the metamodel. _Ebene_ is a level.               |
| flux OData      | OData feed   | flujo OData  | OData-Feed   | What a tool reads. _Fuente_ in Spanish is a source. |
| source OData    | OData source | fuente OData | OData-Quelle | What feeds an inventory.                            |
| jeton           | token        | token        | Token        |                                                     |

## Feedback and administration

| French (source)       | English        | Spanish                   | German                     | Notes                                                                               |
| --------------------- | -------------- | ------------------------- | -------------------------- | ----------------------------------------------------------------------------------- |
| remontée terrain      | field feedback | comentario de campo       | Rückmeldung aus der Praxis | The page and the module. One item is _feedback_ in French, _Rückmeldung_ in German. |
| verbatim              | verbatim       | verbatim                  | Originalaussage            | The words as written, in the analysis.                                              |
| paramètres de l’outil | tool settings  | ajustes de la herramienta | Tool-Einstellungen         |                                                                                     |
| journal d’audit       | audit log      | registro de auditoría     | Audit-Protokoll            |                                                                                     |
| journal de sécurité   | security log   | registro de seguridad     | Sicherheitsprotokoll       |                                                                                     |
| connexion             | sign-in        | inicio de sesión          | Anmeldung                  | To an account. A connection between shapes is another notion.                       |

## Style

- **French:** _vous_, « guillemets » with narrow spaces, no English word when a French one is usual.
- **English:** American spelling, sentence case, “curly quotes”.
- **Spanish:** _usted_, «comillas».
- **German:** _Sie_, „Anführungszeichen“, nouns of the product written as compounds
  (_Katalogeinstellungen_), a hyphen after an acronym or a foreign word (_OData-Feed_,
  _RACI-Matrix_). Role names use the generic form shown above; whole sentences prefer
  neutral wording (_Personen_, _Mitglieder_).
- Product and standard names are never translated: Scalengi, Modeling, BPMN, ArchiMate,
  UML, GRAFCET, SIPOC, RACI, OData.
