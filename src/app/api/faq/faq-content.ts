export function prepareFaqMarkdown({
  locale,
  sectionKey,
  title,
  contentMdx,
}: {
  locale: string;
  sectionKey: string;
  title: string;
  contentMdx: string;
}): string {
  // Match the audited legacy answer so an editorial update can still take effect.
  if (
    locale === 'pt-PT' &&
    sectionKey === 'getting-started-and-accounts' &&
    title === 'Não recebi o e-mail de boas-vindas. A minha conta está ativa?' &&
    contentMdx.includes('Estamos a registar alguns atrasos na entrega de e-mails')
  ) {
    return [
      'Se já consegue entrar, pode começar a criar a sua história.',
      'Não recebeu o código de verificação? Volte ao registo e escolha Reenviar no ecrã do código.',
    ].join('\n\n');
  }

  // Some stored answers used escaped paragraph breaks instead of real newlines.
  return contentMdx.replace(/(?:\\r\\n|\\n){2,}/g, '\n\n');
}
