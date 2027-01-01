"""Stage Skynet MCP client assets for the Commander installer."""
import hashlib,json,posixpath,re,shutil
from pathlib import Path

def stage_mod(mod,version,commit):
 """Populate a new directory using the same allowlist for both installers."""
 root=Path(__file__).resolve().parent
 mod.mkdir()
 mapping=json.loads((root/'deployment/modules.json').read_text('utf-8'))
 harness={'HARNESS.md':'README.md','DSH.md':'DSH/README.md','CODEX_DEPLOY.md':'Codex/README.md',
  'doctor.py':'doctor.py','DOCTOR.md':'DOCTOR.md',
  'harness_link.js':'DSH/harness_link.js','dsh_tailer.js':'DSH/dsh_tailer.js',
  'dsh_ticket_plugin.mjs':'DSH/dsh_ticket_plugin.mjs','dsh_ticket_notifications.mjs':'DSH/dsh_ticket_notifications.mjs',
  'codex_link.js':'Codex/codex_link.js','prompts/onceopen.md':'DSH/prompts/onceopen.md',
  'ticket_runtime.js':'DSH/legacy/ticket_runtime.js','ticket_store.js':'DSH/legacy/ticket_store.js',
  'legacy/codex_link.js':'Codex/legacy/codex_link.js','legacy/codex_desktop.ps1':'Codex/legacy/codex_desktop.ps1',
  'legacy/codex.target.example.json':'Codex/legacy/codex.target.example.json'}
 docs={'deployment_layout.md':'MODULES.md','tickets_deployment.md':'harness/DSH/TICKETS.md',
  'ticket_results_ui.md':'harness/TICKET_DETAILS.md','ticket_notifications.md':'harness/TICKET_NOTIFICATIONS.md',
  'localization.md':'harness/LOCALIZATION.md','settings_page.md':'harness/SETTINGS.md','main_agent_mode.md':'harness/MAIN_AGENT_MODE.md','DEPLOY.md':'README.md'}
 identities={**mapping,**{'comms/'+s:'harness/'+d for s,d in harness.items()}}
 identities.update({'doc/'+p.name:'docs/'+p.name for p in (root/'doc').glob('*.md')})
 def render(source,destination):
  text=(root/source).read_text('utf-8')
  def link(match):
   label,target=match.group(1),match.group(2)
   if re.match(r'\w+://',target) or target.startswith('#'):return match.group(0)
   path,sep,anchor=target.partition('#');resolved=posixpath.normpath(posixpath.join(posixpath.dirname(source),path))
   mapped=identities.get(resolved)
   if mapped:return '['+label+']('+posixpath.relpath(mapped,posixpath.dirname(destination) or '.')+(sep+anchor if sep else '')+')'
   return match.group(0)
  return re.sub(r'(?<!!)\[([^\]]+)\]\(([^)]+)\)',link,text)
 for source,dest in mapping.items():
  path=mod/dest;path.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(root/source,path)
 for source,dest in [('deployment/launch_mcp.py','mcp_server.py'),('deployment/launch_tickets.py','ticket_scheduler.py'),
     ('LICENSE','LICENSE'),('persona.md','persona.md')]:
  shutil.copyfile(root/source,mod/dest)
 for folder in ('portrait','language_cn','language_en'):
  shutil.copytree(root/'deployment/assets'/folder,mod/folder)
 for source,dest in harness.items():
  path=mod/'harness'/dest;path.parent.mkdir(parents=True,exist_ok=True)
  if path.suffix=='.md':path.write_text(render('comms/'+source,'harness/'+dest),encoding='utf-8')
  else:shutil.copyfile(root/'comms'/source,path)
 path=mod/'harness/Codex/prompts/onceopen.md';path.parent.mkdir(parents=True,exist_ok=True);shutil.copyfile(root/'comms/prompts/onceopen.md',path)
 for p in (root/'doc').glob('*.md'):
  path=mod/'docs'/p.name;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(render('doc/'+p.name,'docs/'+p.name),encoding='utf-8')
 for source,dest in docs.items():
  path=mod/dest;path.parent.mkdir(parents=True,exist_ok=True);path.write_text(render('doc/'+source,dest),encoding='utf-8')
 (mod/'comms').mkdir()
 (mod/'setting.ini').write_text('[AgentInspector]\nToggleKey=N\nLanguage=\nShotSaveFull=false\n\n[MCP]\nCompactReplies=false\n\n[Tickets]\nMainAgentOnly=false\n',encoding='utf-8')
 digest=lambda p:hashlib.sha256(p.read_bytes()).hexdigest()
 files={p.relative_to(mod).as_posix():digest(p) for p in sorted(mod.rglob('*')) if p.is_file()}
 assert not any('anchorchain' in n.lower() or '__pycache__' in n or n.startswith('comms/') for n in files)
 assert not any(n.endswith(('.log','.jsonl','.token','.pyc')) for n in files)
 manifest={'version':version,'tag':'v'+version,'sourceCommit':commit,'engine':'commander','files':files}
 (mod/'release-manifest.json').write_text(json.dumps(manifest,indent=2)+'\n',encoding='utf-8')
