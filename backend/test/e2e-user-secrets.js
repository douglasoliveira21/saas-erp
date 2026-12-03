// Teste de ponta a ponta: nenhuma resposta da API pode levar o hash de senha (nem o hash do código de
// verificação do portal), e os fluxos que PRECISAM ler esses hashes continuam funcionando.
//   bash test/e2e-provision.sh start
//   subir o backend contra esse banco com PORT=5099 RATE_LIMIT=off (mesmo JWT_SECRET do provision)
//   E2E_DB_URL=postgres://postgres@127.0.0.1:54329/e2e_http E2E_API=http://127.0.0.1:5099 node test/e2e-user-secrets.js
// NUNCA use banco real. Pode rodar várias vezes no mesmo banco.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Client } = require('pg');
const bcrypt = require('bcrypt');

const API = process.env.E2E_API || 'http://127.0.0.1:5099';
const dbUrl = process.env.E2E_DB_URL;
if (!dbUrl || !/127\.0\.0\.1|localhost/.test(dbUrl)) {
  console.error('Defina E2E_DB_URL apontando para um Postgres LOCAL descartavel.');
  process.exit(2);
}
const SUPER_SECRET = process.env.SUPER_ADMIN_JWT_SECRET || `${process.env.JWT_SECRET || 'e2e-secret-e2e-secret-e2e-secret-12'}-super-admin-dev-only`;
const RUN = crypto.randomBytes(4).toString('hex');
const PASSWORD = 'Senha@12345';

let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log('  ok  ', name); } catch (e) { console.error('  FALHOU', name, '\n        ', e.message); process.exitCode = 1; }
};

// Procura segredos em qualquer profundidade: hash bcrypt em qualquer campo, "password" preenchido
// (o '***' que a auditoria grava no lugar do segredo é aceito) e o hash do código do portal.
function secretsIn(value, path = '$', found = []) {
  if (typeof value === 'string' && /\$2[abxy]\$\d\d\$/.test(value)) found.push(path);
  if (!value || typeof value !== 'object') return found;
  for (const [key, item] of Object.entries(value)) {
    if (/^(password|password_hash|passwordHash)$/i.test(key) && item !== '***') found.push(`${path}.${key}`);
    else if (/^verification_?code_?hash$/i.test(key) && item !== null && item !== '***') found.push(`${path}.${key}`);
    else secretsIn(item, `${path}.${key}`, found);
  }
  return found;
}

const request = async (method, path, token, body) => {
  const res = await fetch(API + '/api' + path, {
    method,
    headers: { 'content-type': 'application/json', ...(token ? { authorization: 'Bearer ' + token } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* sem corpo */ }
  return { status: res.status, json };
};
// Chamada que precisa dar certo E não pode trazer segredo nenhum.
const clean = async (method, path, token, body) => {
  const r = await request(method, path, token, body);
  assert.ok([200, 201].includes(r.status), `${method} ${path} -> ${r.status} ${JSON.stringify(r.json)}`);
  assert.deepEqual(secretsIn(r.json), [], `${method} ${path} vazou segredo`);
  return r.json;
};
const signSuper = (sub) => {
  const part = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const data = part({ alg: 'HS256', typ: 'JWT' }) + '.' + part({ sub, type: 'super_admin', exp: Math.floor(Date.now() / 1000) + 600 });
  return data + '.' + crypto.createHmac('sha256', SUPER_SECRET).update(data).digest('base64url');
};
const sha256 = (v) => crypto.createHash('sha256').update(v).digest('hex');

(async () => {
  const db = new Client({ connectionString: dbUrl });
  await db.connect();
  const one = async (sql, p) => (await db.query(sql, p)).rows[0];
  const id = async (sql, p) => (await one(sql + ' RETURNING id', p)).id;

  const modules = ['products', 'sales', 'financeiro', 'reports', 'stock', 'service_orders', 'vehicles', 'commissions', 'crm', 'orcamentos', 'customer_portal', 'controles_erp'];
  const plan = await id('INSERT INTO plans (name, modules) VALUES ($1, $2::jsonb)', ['sec-' + RUN, JSON.stringify(modules)]);
  const mkTenant = (name) => id("INSERT INTO tenants (name, slug, status, plan_id) VALUES ($1,$2,'ativo',$3)", [name, `${name}-${RUN}`, plan]);
  const A = await mkTenant('sec-a');
  const B = await mkTenant('sec-b');
  const hash = await bcrypt.hash(PASSWORD, 10);
  const mkUser = async (tenant, role, label) => {
    const email = `${label}-${RUN}@e2e.test`;
    return { email, id: await id('INSERT INTO users (tenant_id, name, email, password, role) VALUES ($1,$2,$3,$4,$5)', [tenant, label, email, hash, role]) };
  };
  const admin = await mkUser(A, 'admin', 'admin-a');
  const tech = await mkUser(A, 'tecnico', 'tecnico-a');
  const techB = await mkUser(B, 'tecnico', 'tecnico-b');
  const customer = await id("INSERT INTO customers (tenant_id, name) VALUES ($1,'Cliente A')", [A]);
  const product = await id("INSERT INTO products (tenant_id, name, code, purchase_price, sale_price, quantity) VALUES ($1,'Produto',$2,5,10,50)", [A, 'S' + RUN]);

  const tryLogin = (email, password = PASSWORD) => request('POST', '/auth/login', null, { email, password });
  const login = async (email, password = PASSWORD) => (await clean('POST', '/auth/login', null, { email, password })).access_token;
  let token, techToken;

  console.log('Login e sessão');
  await check('login lê o hash: senha certa entra, senha errada não', async () => {
    token = await login(admin.email);
    techToken = await login(tech.email);
    assert.equal((await tryLogin(admin.email, 'errada-123')).status, 401);
  });
  await check('/auth/me e /auth/session', async () => {
    await clean('GET', '/auth/me', token);
    await clean('GET', '/auth/session', token);
  });

  console.log('Rotas de usuários');
  await check('GET /users/technicians (técnico): sem hash e só do próprio tenant', async () => {
    const rows = await clean('GET', '/users/technicians', techToken);
    assert.deepEqual(rows.map((u) => u.id), [tech.id]);
    assert.ok(!rows.some((u) => u.id === techB.id));
  });
  await check('GET /users e GET /users/:id', async () => {
    assert.equal((await clean('GET', '/users', token)).length, 2);
    assert.equal((await clean('GET', '/users/' + tech.id, token)).email, tech.email);
  });
  await check('criar usuário não devolve o hash e o novo usuário consegue entrar', async () => {
    const email = `novo-${RUN}@e2e.test`;
    const created = await clean('POST', '/users', token, { name: 'Novo', email, password: PASSWORD, role: 'tecnico' });
    assert.equal(created.email, email);
    await login(email);
  });
  await check('admin troca a senha: resposta limpa, a nova entra e a antiga não', async () => {
    const target = await mkUser(A, 'tecnico', 'troca');
    await clean('PATCH', '/users/' + target.id, token, { password: 'Outra@12345' });
    await login(target.email, 'Outra@12345');
    assert.equal((await tryLogin(target.email)).status, 401);
    // Editar sem mandar senha não pode apagar nem alterar o hash.
    const before = (await one('SELECT password FROM users WHERE id=$1', [target.id])).password;
    await clean('PATCH', '/users/' + target.id, token, { name: 'Renomeado' });
    assert.equal((await one('SELECT password FROM users WHERE id=$1', [target.id])).password, before);
    await login(target.email, 'Outra@12345');
  });
  await check('perfil: a senha atual é conferida contra o hash gravado', async () => {
    const me = await mkUser(A, 'tecnico', 'perfil');
    const myToken = await login(me.email);
    const wrong = await request('POST', '/auth/update-profile', myToken, { currentPassword: 'errada-123', password: 'Outra@12345' });
    assert.equal(wrong.status, 400, JSON.stringify(wrong.json));
    assert.match(wrong.json.message, /Senha atual incorreta/);
    await clean('POST', '/auth/update-profile', myToken, { name: 'Meu Nome' });
    await clean('POST', '/auth/update-profile', myToken, { currentPassword: PASSWORD, password: 'Outra@12345' });
    assert.notEqual((await one('SELECT password FROM users WHERE id=$1', [me.id])).password, hash);
  });

  console.log('Usuário carregado por relação');
  const hasUser = (value, userId, label) => assert.equal(value?.id, userId, label + ' deveria trazer o usuário relacionado');
  await check('ordem de serviço: criar, listar, abrir e editar', async () => {
    const created = await clean('POST', '/service-orders', token, { customerId: customer, technicianId: tech.id, serviceType: 'Manutenção', customerReport: 'Não liga' });
    hasUser(created.technician, tech.id, 'POST');
    hasUser((await clean('GET', '/service-orders/' + created.id, techToken)).technician, tech.id, 'GET :id');
    hasUser((await clean('GET', '/service-orders', techToken))[0].technician, tech.id, 'GET');
    await clean('PATCH', '/service-orders/' + created.id, token, { diagnosis: 'Fonte' });
    await clean('GET', '/service-orders/technicians', techToken);
  });
  await check('venda, tarefa financeira, relatório e dashboard', async () => {
    const sale = await id("INSERT INTO sales (tenant_id, technician_id, customer_id, payment_method, subtotal, total_amount, installments) VALUES ($1,$2,$3,'pix',100,100,1)", [A, tech.id, customer]);
    await db.query("INSERT INTO financial_tasks (tenant_id, sale_id, type, due_date) VALUES ($1,$2,'emitir_nota',CURRENT_DATE)", [A, sale]);
    hasUser((await clean('GET', '/sales/' + sale, token)).technician, tech.id, 'GET /sales/:id');
    await clean('GET', '/sales', token);
    const tasks = await clean('GET', '/financial-tasks', token);
    hasUser(tasks[0].sale.technician, tech.id, 'GET /financial-tasks');
    await clean('GET', '/financial-tasks/pending', token);
    await clean('GET', '/reports/sales', token);
    await clean('GET', '/dashboard', token);
  });
  await check('veículo, oportunidade e orçamento', async () => {
    const vehicle = await clean('POST', '/vehicles', token, { plate: 'S' + RUN.slice(0, 6), model: 'Carro', technicianId: tech.id });
    hasUser((await clean('GET', '/vehicles/' + vehicle.id, token)).technician, tech.id, 'GET /vehicles/:id');
    await clean('GET', '/vehicles', token);
    await clean('GET', '/vehicles/by-technician/' + tech.id, token);
    await clean('PATCH', '/vehicles/' + vehicle.id, token, { model: 'Outro' });
    const opportunity = await clean('POST', '/crm/opportunities', token, { title: 'Negócio', customerId: customer });
    hasUser((await clean('GET', '/crm/opportunities/' + opportunity.id, token)).owner, admin.id, 'GET /crm/opportunities/:id');
    await clean('GET', '/crm/opportunities', token);
    await clean('PATCH', '/crm/opportunities/' + opportunity.id, token, { title: 'Negócio 2' });
    const quote = await clean('POST', '/quotes', token, { customerId: customer, items: [], subtotal: 10, totalAmount: 10, validUntil: '2030-01-01' });
    hasUser((await clean('GET', '/quotes/' + quote.id, token)).createdBy, admin.id, 'GET /quotes/:id');
    await clean('GET', '/quotes', token);
  });
  await check('comissão e estoque, inclusive a cópia que vai para a auditoria na exclusão', async () => {
    const commission = await clean('POST', '/commissions', token, { technicianId: admin.id, type: 'avulsa', baseValue: 100, percentage: 10, amount: 10 });
    hasUser((await clean('GET', '/commissions/' + commission.id, token)).technician, admin.id, 'GET /commissions/:id');
    await clean('GET', '/commissions', token);
    await clean('PATCH', `/commissions/${commission.id}/cancel`, token, { reason: 'teste' });
    await clean('DELETE', '/commissions/' + commission.id, token);
    const movement = await clean('POST', '/stock/movements', token, { productId: product, type: 'entrada', quantity: 1 });
    hasUser(movement.user, admin.id, 'POST /stock/movements');
    await clean('GET', '/stock/movements', token);
    await clean('GET', '/stock/movements/' + movement.id, token);
    await clean('DELETE', '/stock/movements/' + movement.id, token);
    // O que foi gravado agora já nasce sem hash no banco.
    await new Promise((resolve) => setTimeout(resolve, 500));
    const rows = (await db.query("SELECT old_data, new_data FROM audit_logs WHERE tenant_id=$1 AND action IN ('commission.deleted','stock.movement_deleted')", [A])).rows;
    assert.equal(rows.length, 2);
    assert.deepEqual(secretsIn(rows), []);
  });

  console.log('Auditoria');
  await check('registro antigo com hash gravado não sai na leitura (tenant e super admin)', async () => {
    const legacy = await id("INSERT INTO audit_logs (tenant_id, user_id, action, entity, old_data, new_data) VALUES ($1,$2,'commission.deleted','commission',$3,$4)", [A, admin.id, JSON.stringify({ id: 'x', technician: { id: tech.id, password: hash } }), JSON.stringify({ list: [{ password: hash }], body: { password: '***' } })]);
    const mine = (await clean('GET', '/audit/logs', token)).find((l) => l.id === legacy);
    assert.equal(mine.oldData.technician.id, tech.id);
    assert.equal(mine.newData.body.password, '***');
    hasUser(mine.user, admin.id, 'GET /audit/logs');
  });
  await check('histórico de operações', async () => {
    for (const run of (await clean('GET', '/operations/executions?limit=200', token))) await clean('GET', '/operations/executions/' + run.id, token);
  });

  console.log('Painel do super admin');
  const superEmail = `super-${RUN}@e2e.test`;
  const superId = await id("INSERT INTO super_admins (name, email, password, active) VALUES ('Super',$1,$2,true)", [superEmail, hash]);
  const superToken = signSuper(superId);
  await check('usuários do tenant: listar e trocar senha', async () => {
    await clean('GET', `/super-admin/tenants/${A}/users`, superToken);
    const target = await mkUser(A, 'tecnico', 'super-troca');
    await clean('PATCH', `/super-admin/tenants/${A}/users/${target.id}`, superToken, { password: 'Outra@12345' });
    await login(target.email, 'Outra@12345');
  });
  await check('auditoria, contas bloqueadas e super admins', async () => {
    await clean('GET', '/super-admin/security/audit-logs', superToken);
    await clean('GET', '/super-admin/security/locked-accounts', superToken);
    await clean('GET', '/super-admin/admins', superToken);
  });

  console.log('Portal do cliente');
  const portalEmail = `portal-${RUN}@e2e.test`;
  const portalLogin = (password) => request('POST', '/portal/public/login', null, { email: portalEmail, password });
  const code = '123456';
  const setCode = () => db.query("UPDATE portal_users SET verification_code_hash=$2, verification_expires_at=now() + interval '10 minutes' WHERE email=$1", [portalEmail, sha256(code)]);
  let portalToken;
  await check('criar, listar e editar usuário do portal', async () => {
    const created = await clean('POST', '/portal/admin/users', token, { customerId: customer, name: 'Portal', email: portalEmail, password: PASSWORD, role: 'admin' });
    await setCode();
    assert.ok((await clean('GET', '/portal/admin/users', token)).some((u) => u.id === created.id));
    await clean('PATCH', '/portal/admin/users/' + created.id, token, { department: 'TI' });
  });
  await check('confirmação de e-mail lê o hash do código e o apaga', async () => {
    await db.query("UPDATE portal_users SET status='pending' WHERE email=$1", [portalEmail]);
    assert.equal((await request('POST', '/portal/public/verify-email', null, { email: portalEmail, code: '000000' })).status, 400);
    await clean('POST', '/portal/public/verify-email', null, { email: portalEmail, code });
    const row = await one('SELECT status, verification_code_hash FROM portal_users WHERE email=$1', [portalEmail]);
    assert.equal(row.status, 'active');
    assert.equal(row.verification_code_hash, null);
  });
  await check('login, /portal/me e usuários vistos pelo próprio portal', async () => {
    assert.equal((await portalLogin('errada-123')).status, 401);
    portalToken = (await clean('POST', '/portal/public/login', null, { email: portalEmail, password: PASSWORD })).accessToken;
    await clean('GET', '/portal/me', portalToken);
    await setCode();
    await clean('GET', '/portal/users', portalToken);
    const other = await clean('POST', '/portal/users', portalToken, { name: 'Outro', email: 'outro-' + portalEmail, password: PASSWORD });
    await clean('PATCH', '/portal/users/' + other.id, portalToken, { department: 'TI' });
    const me = await one('SELECT id, tenant_id FROM portal_users WHERE email=$1', [portalEmail]);
    await db.query("INSERT INTO portal_tickets (tenant_id, customer_id, portal_user_id, glpi_ticket_id, glpi_entity_id, title, description) VALUES ($1,$2,$3,$4,1,'Chamado','Texto')", [me.tenant_id, customer, me.id, crypto.randomInt(1, 1e8)]);
    const tickets = await clean('GET', '/portal/tickets', portalToken);
    hasUser(tickets[0].requester, me.id, 'GET /portal/tickets');
  });
  await check('recuperação de senha do portal: confere o código, apaga e a nova senha entra', async () => {
    await setCode();
    await clean('POST', '/portal/public/reset-password', null, { email: portalEmail, code, password: 'Outra@12345' });
    assert.equal((await one('SELECT verification_code_hash FROM portal_users WHERE email=$1', [portalEmail])).verification_code_hash, null);
    await clean('POST', '/portal/public/login', null, { email: portalEmail, password: 'Outra@12345' });
    assert.equal((await portalLogin(PASSWORD)).status, 401);
  });

  await db.end();
  console.log(`\n${passed} verificações ok${process.exitCode ? ' (houve falhas)' : ''}`);
})().catch((e) => { console.error(e); process.exit(1); });
