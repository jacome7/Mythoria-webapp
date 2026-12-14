import { prepareFaqMarkdown } from './faq-content';

const welcomeFaq = {
  locale: 'pt-PT',
  sectionKey: 'getting-started-and-accounts',
  title: 'Não recebi o e-mail de boas-vindas. A minha conta está ativa?',
  contentMdx:
    'Se não recebeu o e-mail de boas-vindas logo após o registo, não se preocupe! \\n\\nEstamos a registar alguns atrasos na entrega de e-mails para contas em Portugal (pt-PT). A sua conta está ativa.',
};

test('replaces the audited incident notice with separate sign-in and verification advice', () => {
  const answer = prepareFaqMarkdown(welcomeFaq);
  expect(answer).toBe(
    'Se já consegue entrar, pode começar a criar a sua história.\n\n' +
      'Não recebeu o código de verificação? Volte ao registo e escolha Reenviar no ecrã do código.',
  );
});

test('normalizes stored paragraph escapes and preserves ordinary Markdown formatting', () => {
  const contentMdx = '**Primeiro**\\n\\nSegundo\\r\\n\\r\\nTerceiro\n\n- Quarto';
  expect(prepareFaqMarkdown({ ...welcomeFaq, contentMdx })).toBe(
    '**Primeiro**\n\nSegundo\n\nTerceiro\n\n- Quarto',
  );
});

test('preserves editorial updates and unrelated translations', () => {
  const contentMdx = 'Nova resposta publicada pela equipa.';
  expect(prepareFaqMarkdown({ ...welcomeFaq, contentMdx })).toBe(contentMdx);
  expect(prepareFaqMarkdown({ ...welcomeFaq, locale: 'en-US' })).toContain(
    'Estamos a registar alguns atrasos',
  );
  expect(prepareFaqMarkdown({ ...welcomeFaq, title: 'Outra pergunta' })).toContain(
    'Estamos a registar alguns atrasos',
  );
});
