import { readFileSync } from 'node:fs'
import { db, hash, transaction } from './db.ts'
import { store } from './objects.ts'

// Snapshot exported from Create. Restore the original identifiers and execution times,
// but never import the test user's identity, credentials, sessions or play counts.
const asset = (name: string) => readFileSync(new URL('./showcase/' + name, import.meta.url))
const record = JSON.parse(asset('record.json').toString())
export async function installShowcase() {
  const { task, version, game, title, idea, summary, created, finished, digest, published, steps } =
    record
  const exists = db.prepare('SELECT 1 FROM tasks WHERE id=?')
  if (exists.get(task)) return
  const owner = db.prepare("SELECT id FROM users WHERE email='demo@pier.test'").get()?.id
  if (!owner) throw Error('示例账号未初始化')
  const manifest = asset('manifest.json')
  if (hash(manifest) !== digest) throw Error('示例清单摘要不匹配')
  const bundle = JSON.parse(manifest.toString())
  if (bundle.protocol !== 1 || bundle.version !== version) throw Error('示例版本不一致')
  for (const file of ['game.js', 'scene.png']) {
    const bytes = asset(file)
    if (hash(bytes) !== bundle.files[file]) throw Error('示例文件摘要不匹配')
    await store.put(version + '-' + file, bytes)
  }
  await store.put(version + '-manifest.json', manifest)
  transaction(() => {
    if (exists.get(task)) return
    db.prepare(
      "INSERT INTO tasks(id,owner,prompt,title,provider,created,status,attempt,finished) VALUES(?,?,?,?,'model',?,'succeeded',1,?)",
    ).run(task, owner, idea, title, created, finished)
    db.prepare('INSERT INTO revisions(task,root) VALUES(?,?)').run(task, task)
    const addStep = db.prepare('INSERT INTO steps(task,stage,detail,time) VALUES(?,?,?,?)')
    for (const s of steps) addStep.run(task, s.stage, s.detail, s.time)
    db.prepare(
      'INSERT INTO versions(id,task,title,summary,theme,mode,digest,created) VALUES(?,?,?,?,?,?,?,?)',
    ).run(version, task, title, summary, bundle.rules.theme, bundle.rules.mode, digest, finished)
    db.prepare('INSERT INTO games(id,version,published) VALUES(?,?,?)').run(
      game,
      version,
      published,
    )
    db.prepare('INSERT INTO releases(root,game,version,time) VALUES(?,?,?,?)').run(
      task,
      game,
      version,
      published,
    )
  })
}
