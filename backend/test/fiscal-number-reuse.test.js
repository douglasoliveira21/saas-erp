const test = require('node:test');
const assert = require('node:assert/strict');
const { NfeService } = require('../dist/modules/fiscal/services/nfe.service');

// Emite com a SEFAZ simulada e devolve quantas vezes o número reservado foi liberado.
async function emit({ cStat, signError, sendError }) {
  const invoice = { id: 'nota', taxDetails: {} };
  const config = { id: 'cfg', stateRegistration: '1', nfeSeries: 1, environment: 2 };
  const service = new NfeService(
    { findOne: async () => invoice, save: async value => value },
    { findOne: async () => config },
    { getHttpsAgent: async () => ({}) },
    {},
  );
  const released = [];
  service.logger = { log() {} };
  service.reserveFiscalNumber = async () => 10;
  service.releaseFiscalNumber = async (_id, number) => released.push(number);
  service.generateAccessKey = () => '1'.repeat(44);
  service.buildNfeXml = () => '<NFe></NFe>';
  service.signNfeXml = async xml => { if (signError) throw new Error('certificado'); return xml; };
  service.soapRequest = async () => {
    if (sendError) throw new Error('timeout');
    return `<cStat>104</cStat><protNFe><cStat>${cStat}</cStat><xMotivo>motivo</xMotivo></protNFe>`;
  };
  await service.emit('nota', { items: [{}] }, 'cert').catch(() => {});
  return released;
}

test('rejeição comum devolve o número', async () => {
  assert.deepEqual(await emit({ cStat: '232' }), [10]);
});

test('falha antes do envio devolve o número', async () => {
  assert.deepEqual(await emit({ signError: true }), [10]);
});

test('falha durante o envio não devolve o número', async () => {
  assert.deepEqual(await emit({ sendError: true }), []);
});

for (const cStat of ['204', '539', '206', '302']) {
  test(`retorno ${cStat} não devolve o número`, async () => {
    assert.deepEqual(await emit({ cStat }), []);
  });
}
