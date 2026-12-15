import type { GuideContent } from './types';

const hub = { href: '/pt-PT/lp', label: 'Explorar todos os guias para livros personalizados' };

export const comicGuide: GuideContent = {
  locale: 'pt-PT',
  slug: 'banda-desenhada-personalizada',
  title: 'Como criar uma banda desenhada personalizada',
  description:
    'Parta de um desenho ou de uma frase e crie uma aventura ilustrada em estilo de banda desenhada europeia. Veja um exemplo e conheça os limites do formato.',
  eyebrow: 'Guia de ilustração',
  updatedAt: '2026-12-15',
  readingTime: '2 minutos',
  intro: [
    'Uma bola de futebol fica presa no céu. Quem a vai buscar? Uma ideia destas cabe numa frase e já sugere uma imagem. Para tornar a aventura pessoal, experimente trocar a bola pelo objeto que a criança leva para todo o lado.',
    'Na Mythoria, banda desenhada europeia é um estilo visual para um livro ilustrado. A composição de cada página pode variar. Se precisa de uma grelha exata de vinhetas, balões de fala ou uma prancha pronta a publicar, este formato não garante esses elementos.',
  ],
  sections: [
    {
      id: 'uma-ideia',
      heading: 'Escolha o detalhe que se vai repetir',
      paragraphs: [
        'Peça à criança que desenhe algo impossível. No nosso exemplo, a Mica inventou uma bicicleta com rodas de sabão. Quando começa a chover, a bicicleta sobe em vez de deslizar. As rodas transparentes ajudam a reconhecer o veículo em cada cena.',
        'Se preferir começar por texto, descreva o que a personagem faz e o que muda à sua volta. Se usar uma imagem de referência, escolha um desenho original que tenha autorização para utilizar e retire assinaturas ou dados pessoais.',
      ],
    },
    {
      id: 'tres-cenas',
      heading: 'Experimente este início em três cenas',
      paragraphs: [
        '“A Mica vai entregar um bolo à avó. Leva uma bicicleta azul com rodas de sabão e um capacete amarelo. Quero uma aventura divertida para ler a dois, com frases curtas e ilustrações em estilo de banda desenhada europeia.”',
      ],
      bullets: [
        'À primeira gota de chuva, a roda da frente descola do chão. A Mica aperta a caixa do bolo contra o guiador.',
        'Uma rajada leva a bicicleta até ao telhado da avó. Da janela, a avó aponta para o estendal.',
        'A Mica agarra uma toalha e usa-a como paraquedas. O bolo chega inteiro. O glacé fica no capacete.',
      ],
    },
    {
      id: 'revisao',
      heading: 'Leia uma vez sem olhar para as palavras',
      paragraphs: [
        'Consegue perceber quando a bicicleta levanta voo? A caixa continua nas mãos da Mica? Verifique se a ação é clara e se o objeto principal se reconhece de uma ilustração para a seguinte. Volte ao texto e leia as falas em voz alta antes de partilhar o livro.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Posso escolher quantas vinhetas aparecem em cada página?',
      answer:
        'Pode sugerir uma sequência de ações. O estilo visual não assegura um número fixo de vinhetas nem uma posição específica para cada fala.',
    },
    {
      question: 'Preciso de saber desenhar?',
      answer:
        'Pode começar com uma descrição curta da personagem, daquilo que procura e do primeiro obstáculo. Um desenho original é opcional.',
    },
    {
      question: 'O desenho da criança aparece igual no livro?',
      answer:
        'Um desenho pode inspirar as novas ilustrações. Se quiser preservar o traço original, guarde o desenho para oferecer juntamente com o livro.',
    },
  ],
  featuredSample: {
    title: 'A Equipa que Marcou um Golo nas Estrelas',
    href: '/pt-PT/sample-books/a-equipa-que-marcou-um-golo-nas-estrelas',
    label: 'Ver a aventura da equipa',
  },
  landingPage: {
    href: '/pt-PT/lp/livro-personalizado-crianca',
    label: 'Criar um livro para uma criança',
  },
  hub,
};

export const adultBooksGuide: GuideContent = {
  locale: 'pt-PT',
  slug: 'livros-personalizados-para-adultos',
  title: 'Livros personalizados para adultos',
  description:
    'Escolha entre um livro de memórias para o casal, uma história de família e uma biografia. Veja como começar cada livro e o que rever antes de o oferecer.',
  eyebrow: 'Guia de presentes',
  updatedAt: '2026-12-15',
  readingTime: '2 minutos',
  intro: [
    'Na gaveta da cozinha há uma chave de uma casa que já ninguém habita. Para o casal que lá viveu, é a chave da primeira casa. Para os filhos, abre a porta dos almoços de domingo. Para quem saiu da aldeia aos vinte anos, marca o início de uma vida nova.',
    'Antes de escolher o formato, decida quem vai abrir o livro. A mesma chave pode dar origem a três histórias diferentes.',
  ],
  sections: [
    {
      id: 'casal',
      heading: 'Para o casal, ligue duas datas por um pequeno ritual',
      paragraphs: [
        'Comece no dia em que receberam a chave. O que comeram na primeira noite, ainda sem mesa? Salte para a última vez que repetiram a refeição. Um jantar no chão da sala pode ligar o primeiro encontro às bodas de prata.',
        'Para escrever a primeira página, experimente “Conte a nossa mudança de casa através das três vezes em que fizemos um piquenique dentro da sala. Use um tom cúmplice e termine com o brinde de aniversário.”',
      ],
    },
    {
      id: 'familia',
      heading: 'Para a família, convide cada pessoa a recordar uma divisão',
      paragraphs: [
        'Peça uma frase a cada familiar. Quem escolhe a cozinha talvez se lembre do cheiro da canela. Quem prefere a varanda pode recordar uma partida de cartas interrompida pela chuva. Organize os capítulos como uma visita guiada pela casa.',
        'Se as versões de um episódio divergirem, guarde as duas perspetivas com a autorização de quem as contou. Leia o rascunho em conjunto antes de o distribuir pela família.',
      ],
    },
    {
      id: 'biografia',
      heading: 'Para uma biografia, siga uma decisão que mudou a vida',
      paragraphs: [
        'Pergunte à pessoa o que deixou para trás quando pegou na chave pela primeira vez. Anote os factos confirmados em separado das memórias ainda por verificar. Três perguntas ajudam a organizar o relato.',
      ],
      bullets: [
        'Como era um dia normal antes da mudança?',
        'Quem ajudou a tomar a decisão e o que recorda dessa conversa?',
        'Que hábito daquela casa ainda hoje mantém?',
      ],
    },
    {
      id: 'oferta',
      heading: 'Faça uma última leitura antes de oferecer',
      paragraphs: [
        'Confirme nomes, datas e relações familiares. Retire pormenores íntimos e fotografias sem autorização. Se quer manter a surpresa, peça ajuda a uma pessoa de confiança para verificar os factos.',
        'Para oferecer à distância, partilhe o e-book depois de o rever. Se preferir entregar o livro em mãos, confirme a prova de impressão, o preço e o prazo para a morada escolhida antes de pagar.',
      ],
    },
  ],
  faqs: [
    {
      question: 'Posso criar uma biografia com poucas memórias?',
      answer:
        'Sim. Comece por um episódio bem documentado, indique o que sabe e reveja o texto para retirar detalhes inventados ou incertos.',
    },
    {
      question: 'Posso fazer um livro sobre os meus pais sem fotografias?',
      answer:
        'Pode descrever espaços, hábitos e objetos significativos. Uma receita anotada ou a cor da porta de casa podem servir de ponto de partida.',
    },
    {
      question: 'Que livro escolher para um aniversário de casamento?',
      answer:
        'Para oferecer ao casal, combine o relato de uma viagem com um gesto que ainda hoje repetem. Para uma festa em família, pode reunir pequenas recordações de várias gerações.',
    },
  ],
  featuredSample: {
    title: 'Duas Chávenas, Uma Vida',
    href: '/pt-PT/sample-books/duas-chavenas-uma-vida',
    label: 'Ler Duas Chávenas, Uma Vida',
  },
  landingPage: {
    href: '/pt-PT/lp/livro-personalizado-para-casais',
    label: 'Criar um livro para o casal',
  },
  relatedLinks: [
    { href: '/pt-PT/lp/livro-personalizado-avos-netos', label: 'Explorar histórias de família' },
    { href: '/pt-PT/tell-your-story/step-1', label: 'Começar a escrever uma biografia' },
  ],
  hub,
};
