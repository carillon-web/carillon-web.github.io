'use strict';

const CarillonEmailSetup = (() => {
  const byId = id => document.getElementById(id);
  const stages = [
    ['emailWizardDeploy', 'Install the sending service', 'I have the service address'],
    ['emailWizardService', 'Connect the sending service', 'Check connection'],
    ['emailWizardRecipients', 'Choose recipients', 'Continue'],
    ['emailWizardTime', 'Choose a report time', 'Continue to testing'],
    ['emailWizardTest', 'Send two private test messages', 'Send both tests'],
    ['emailWizardInbox', 'Check your inbox', 'Review setup'],
    ['emailWizardReview', 'Review your email settings', 'Finish']
  ];
  const fieldIds = [
    'wizardURL', 'wizardKey', 'wizardCopyKey',
    'wizardReports', 'wizardAlerts', 'wizardTime', 'wizardTestTo', 'wizardEnable',
    'wizardShortReceived', 'wizardReportReceived'
  ];

  async function request(url, key, method = 'GET', data) {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 25000);
    let response, result;
    try {
      response = await fetch(url, {
        method,
        mode: 'cors',
        cache: 'no-store',
        credentials: 'omit',
        redirect: 'error',
        referrerPolicy: 'no-referrer',
        signal: controller.signal,
        headers: {
          Authorization: 'Bearer ' + key,
          ...(data ? {'Content-Type': 'application/json'} : {})
        },
        body: data && JSON.stringify(data)
      });
      result = await response.json().catch(() => null);
    } catch {
      throw Error('The sending service did not respond. Check the connection before trying again.');
    } finally {
      clearTimeout(timeout);
    }
    if (result?.status === 'unknown') {
      throw Error('Delivery is uncertain. Check Gmail Sent Mail before attempting to send again.');
    }
    if (!response.ok || !result) {
      if (response.status === 401 || response.status === 403) {
        throw Error('The sending service rejected the access code or connection. Check the service settings.');
      }
      throw Error('The sending service could not complete this step. Check the setup guide and try again.');
    }
    return result;
  }

  function init(api, close) {
    let step = 0;
    let busy = false;
    let locked = false;
    let revision, database, test;
    const field = id => byId(id).value.trim();
    const status = message => { byId('emailWizardStatus').textContent = Language.text(message); };
    function disable() {
      for (const id of fieldIds.concat(['emailWizardBack', 'emailWizardExit', 'emailWizardNext'])) {
        byId(id).disabled = locked || busy || id === 'emailWizardBack' && step === 0;
      }
      if (stages[step][0] === 'emailWizardInbox' && !(byId('wizardShortReceived').checked && byId('wizardReportReceived').checked)) {
        byId('emailWizardNext').disabled = true;
      }
    }
    function show() {
      for (const [index, [id]] of stages.entries()) byId(id).hidden = step !== index;
      const [, title, action] = stages[step];
      byId('emailWizardTitle').textContent = Language.text(title);
      byId('emailWizardProgress').textContent = Language.text('Step {step} of {total}', {step: step + 1, total: stages.length});
      byId('emailWizardNext').textContent = Language.text(action);
      disable();
      byId('emailWizardTitle').focus();
    }
    function clear() {
      if (busy) return;
      for (const id of fieldIds) {
        const input = byId(id);
        if (input.type === 'checkbox') input.checked = false;
        else if (input.tagName !== 'BUTTON') input.value = '';
      }
      step = 0;
      revision = database = test = undefined;
      byId('wizardKey').type = 'password';
      status('');
    }
    function start() {
      clear();
      const plan = api.plan();
      revision = api.emailRevision();
      database = api.emailDatabase();
      byId('wizardKey').value = Array.from(crypto.getRandomValues(new Uint8Array(32)), value => value.toString(16).padStart(2, '0')).join('');
      byId('wizardReports').value = plan.mail?.morning_report_recipients || '';
      byId('wizardAlerts').value = plan.mail?.email_recipients || '';
      byId('wizardTime').value = plan.mail?.morning_time ?? '05:00';
      show();
    }
    function verifySession() {
      if (revision !== api.emailRevision() || database !== api.emailDatabase() || api.plan().mail?.gateway_url) {
        throw Error('The song database or email settings changed. Exit setup and open it again.');
      }
    }
    function connection() {
      const url = new URL(field('wizardURL'));
      if (!url.hostname.endsWith('.workers.dev') || url.pathname !== '/' || url.port) {
        throw Error('Enter the Cloudflare address ending in workers.dev, without /send.');
      }
      const mail = {gateway_url: url.origin, gateway_key: field('wizardKey')};
      CarillonEmail.settings({...mail, gateway_url: url.href});
      return mail;
    }
    async function checkService() {
      const {gateway_url, gateway_key} = connection();
      const health = await request(gateway_url + '/health', gateway_key);
      if (health.status !== 'ready') throw Error('The sending service is not ready for testing.');
      verifySession();
    }
    function draft() {
      const reports = field('wizardReports'), alerts = field('wizardAlerts');
      if (reports) CarillonEmail.recipients(reports);
      if (alerts) CarillonEmail.recipients(alerts);
      const enabled = byId('wizardEnable').checked;
      const time = field('wizardTime');
      if (enabled && !alerts && !(reports && time)) {
        throw Error('Add alert recipients or choose morning report recipients and a report time before enabling email.');
      }
      return {
        ...connection(), email_recipients: alerts, morning_report_recipients: reports,
        morning_time: time, test_recipient: field('wizardTestTo'), email_enabled: Number(enabled)
      };
    }
    async function testDelivery() {
      const destination = field('wizardTestTo');
      if (CarillonEmail.recipients(destination)[0] !== destination) throw Error('Enter one private test address.');
      const key = JSON.stringify([connection(), destination]);
      const {gateway_url, gateway_key} = connection();
      if (!test || test.key !== key) {
        const createdAt = Date.now();
        test = {key, sent: 0, messages: [
          {kind:'test', subject:'Westminster Chimes and Carillon Bells — Connection test',
            text:'This private message checks email delivery for Westminster Chimes and Carillon Bells.'},
          {kind:'morning-test', subject:'Westminster Chimes and Carillon Bells — Sample morning report',
            text:"CARILLON BELLS — DAILY REPORT\nSample schedule\n\n── Today's schedule ──\n09:00:00 | Sample morning chimes | Daily songs | ×1\n\n── Administration — last 10 entries ──\nSample settings review\n\n── Activity log — last 20 entries ──\nSample song played"}
        ].map(item => ({...item, id: crypto.randomUUID(), createdAt, to: [destination]}))};
        byId('wizardShortReceived').checked = byId('wizardReportReceived').checked = false;
      }
      if (test.sent === test.messages.length) return;
      if (!confirm(Language.text('Send the private setup tests to {address}?', {address: destination}))) return false;
      await checkService();
      for (const message of test.messages.slice(test.sent)) {
        verifySession();
        const response = await request(gateway_url + '/send', gateway_key, 'POST', message);
        if (response.status !== 'sent' || response.id !== message.id) throw Error('The mail provider did not confirm acceptance.');
        test.sent++;
      }
    }
    async function advance() {
      if (busy || locked) return;
      busy = true;
      disable();
      status('');
      let finished = false;
      try {
        verifySession();
        const currentStage = stages[step][0];
        if (currentStage === 'emailWizardDeploy' && field('wizardKey').length < 32) {
          throw Error('Enter the gateway access code used in Cloudflare.');
        }
        if (currentStage === 'emailWizardService') {
          status('Checking the sending service…');
          await checkService();
        }
        if (currentStage === 'emailWizardRecipients') {
          for (const id of ['wizardReports','wizardAlerts']) if (field(id)) CarillonEmail.recipients(field(id));
        }
        if (currentStage === 'emailWizardTime') draft();
        if (currentStage === 'emailWizardTest') {
          status('Checking the sending service and testing delivery…');
          if (await testDelivery() === false) { status(''); return; }
        }
        if (currentStage === 'emailWizardInbox') {
          if (test?.sent !== 2 || !byId('wizardShortReceived').checked || !byId('wizardReportReceived').checked) {
            throw Error('Confirm receipt of both test messages first.');
          }
          const mail = draft();
          const none = Language.text('None selected');
          byId('wizardSummarySender').textContent = mail.gateway_url;
          byId('wizardSummaryReports').textContent = mail.morning_report_recipients || none;
          byId('wizardSummaryAlerts').textContent = mail.email_recipients || none;
          byId('wizardSummaryTime').textContent = mail.morning_time || none;
          byId('wizardSummaryEnabled').textContent = Language.text(mail.email_enabled ? 'On' : 'Off');
        }
        if (currentStage === 'emailWizardReview') {
          if (test?.sent !== 2 || test.key !== JSON.stringify([connection(), field('wizardTestTo')])) {
            throw Error('Return to the test step before saving these settings.');
          }
          const mail = draft();
          const saved = await api.edit(async () => {
            verifySession();
            const current = api.plan();
            await api.save({...current, mail: {...current.mail, ...mail}}, false, 'Automatic email setup completed.');
            return true;
          });
          if (!saved) throw Error('Finish or cancel the unsaved song edits before saving email setup.');
          finished = true;
        } else {
          step++;
          status('');
          show();
        }
      } catch (error) {
        status(error instanceof TypeError ? 'Check the address and try again.' : error.message);
      } finally {
        busy = false;
        if (finished) {
          clear();
          close(true);
        }
        disable();
      }
    }
    byId('emailWizardBack').onclick = () => {
      if (!step || busy || locked) return;
      step--;
      status('');
      show();
    };
    byId('emailWizardExit').onclick = () => { if (!busy) { clear(); close(false); } };
    byId('emailWizardNext').onclick = advance;
    for (const id of ['wizardURL','wizardKey','wizardTestTo']) byId(id).oninput = () => status('');
    byId('wizardCopyKey').onclick = async () => {
      const key = byId('wizardKey');
      try {
        await navigator.clipboard.writeText(field('wizardKey'));
        status('Access code copied. Paste it in the GATEWAY_KEY box in Cloudflare.');
      } catch {
        key.type = 'text';
        key.focus();
        key.select();
        status('Copy the selected access code, then paste it in Cloudflare.');
      }
    };
    for (const id of ['wizardShortReceived','wizardReportReceived']) byId(id).onchange = disable;
    return {start, clear, busy: () => busy, lock(value) { locked = value; disable(); }};
  }

  return {init};
})();
