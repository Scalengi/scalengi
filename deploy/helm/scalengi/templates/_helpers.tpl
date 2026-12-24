{{- define "scalengi.name" -}}
{{- if contains "scalengi" .Release.Name }}{{ .Release.Name | trunc 40 | trimSuffix "-" }}{{ else }}{{ printf "%s-scalengi" (.Release.Name | trunc 31 | trimSuffix "-") }}{{ end }}
{{- end }}

{{- define "scalengi.selector" -}}
app.kubernetes.io/name: scalengi
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{- define "scalengi.labels" -}}
{{ include "scalengi.selector" . }}
app.kubernetes.io/version: {{ .Chart.AppVersion | quote }}
app.kubernetes.io/managed-by: {{ .Release.Service }}
helm.sh/chart: {{ printf "%s-%s" .Chart.Name .Chart.Version | replace "+" "_" }}
{{- end }}

{{- define "scalengi.url" -}}
{{- required "Set url to the exact address people will open, for example --set url=https://scalengi.example.org" .Values.url }}
{{- end }}

{{- define "scalengi.secret" -}}
{{- if .Values.existingSecret }}{{ .Values.existingSecret }}{{ else if .Values.postgresql.enabled }}{{ include "scalengi.name" . }}{{ else }}{{ fail "With postgresql.enabled=false, set existingSecret to a Secret holding the connection URLs (docs/operations/kubernetes.md)" }}{{ end }}
{{- end }}

{{- define "scalengi.image" -}}
{{ .root.Values.image.repository }}/{{ .name }}:{{ .root.Values.image.tag | default .root.Chart.AppVersion }}
{{- end }}

{{/* The `restricted` Pod Security level, without a fixed user ID: the image or the platform
     gives one. */}}
{{- define "scalengi.container" -}}
allowPrivilegeEscalation: false
readOnlyRootFilesystem: true
runAsNonRoot: true
capabilities:
  drop: [ALL]
seccompProfile:
  type: RuntimeDefault
{{- end }}

{{/* One variable read from the Secret: each container names only the keys it needs. */}}
{{- define "scalengi.fromSecret" -}}
- name: {{ .name }}
  valueFrom:
    secretKeyRef:
      name: {{ include "scalengi.secret" .root }}
      key: {{ .key }}
{{- end }}

{{/* A connection URL: composed for the included server, read whole for an external one. */}}
{{- define "scalengi.databaseUrl" -}}
{{- if .root.Values.postgresql.enabled -}}
{{ include "scalengi.fromSecret" (dict "root" .root "name" "DATABASE_PASSWORD" "key" .password) }}
- name: {{ .name }}
  value: postgresql://{{ .role }}:$(DATABASE_PASSWORD)@{{ include "scalengi.name" .root }}-database:5432/{{ .database }}
{{- else -}}
{{ include "scalengi.fromSecret" (dict "root" .root "name" .name "key" .url) }}
{{- end }}
{{- end }}

{{/* The Core also waits for the identity service, without which it does not start. With an
     external database, the restarts of Kubernetes do the waiting instead. */}}
{{- define "scalengi.waitForDatabase" -}}
{{- $identity := .identity }}
{{- with .root }}
{{- if .Values.postgresql.enabled -}}
- name: wait-for-database
  image: {{ .Values.postgresql.image }}
  imagePullPolicy: {{ .Values.image.pullPolicy }}
  command:
    - bash
    - -c
    - |
      until pg_isready -q -t 3 -h {{ include "scalengi.name" . }}-database -U postgres; do sleep 2; done
      {{- if $identity }}
      until timeout 3 bash -c '</dev/tcp/{{ include "scalengi.name" . }}-identity/8788' 2>/dev/null; do sleep 2; done
      {{- end }}
  securityContext:
    runAsUser: {{ .Values.postgresql.runAsUser | int64 }}
    {{- include "scalengi.container" . | nindent 4 }}
  resources:
    requests: { cpu: 10m, memory: 16Mi }
    limits: { memory: 64Mi }
{{- end }}
{{- end }}
{{- end }}

{{/* The plain variables of a container: the operator's map over the chart's, each name once. */}}
{{- define "scalengi.env" -}}
{{- range $name, $value := mergeOverwrite .chart (deepCopy (.operator | default dict)) }}
- name: {{ $name }}
  value: {{ include "scalengi.text" $value | quote }}
{{- end }}
{{- end }}

{{/* Helm reads a number of a values file as a float: 2000000 would print 2e+06. */}}
{{- define "scalengi.text" -}}
{{- if and (kindIs "float64" .) (eq . (floor .)) }}{{ int64 . }}{{ else }}{{ . }}{{ end }}
{{- end }}
