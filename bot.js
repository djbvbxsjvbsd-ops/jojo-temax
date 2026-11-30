const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, StringSelectMenuBuilder } = require('discord.js');
const { getQuestionsByDifficulty } = require('./questions');

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildMembers,
  ]
});

// Armazenamento em memória
const activeGames = new Map();      // channelId -> gameSession
const rankings = new Map();          // userId -> { name, points, wins, totalAnswers, correctAnswers }

// Configurações
const POINTS = {
  easy: 100,
  medium: 200,
  hard: 350
};
const TIME_LIMIT = 20000; // 20 segundos por pergunta
const QUESTIONS_PER_GAME = 10;
const BONUS_SPEED = 50; // bônus por responder rápido (< 5s)

// Dificuldades disponíveis
const DIFFICULTIES = {
  easy: { label: '🟢 Fácil', description: 'Perguntinhas básicas de JoJo - 100pts cada', emoji: '🟢' },
  medium: { label: '🟡 Médio', description: 'Precisa conhecer bem a série - 200pts cada', emoji: '🟡' },
  hard: { label: '🔴 Difícil', description: 'Só pra quem é Stand User de verdade - 350pts cada', emoji: '🔴' },
  all: { label: '⚡ Aleatório', description: 'Mix de todas as dificuldades', emoji: '⚡' }
};

// ==================== FUNÇÕES AUXILIARES ====================

function getUserStats(userId, username) {
  if (!rankings.has(userId)) {
    rankings.set(userId, {
      name: username,
      points: 0,
      wins: 0,
      totalAnswers: 0,
      correctAnswers: 0,
      gamesPlayed: 0,
    });
  }
  const stats = rankings.get(userId);
  stats.name = username; // atualiza nome
  return stats;
}

function getRankingEmbed() {
  const sorted = [...rankings.entries()]
    .sort(([, a], [, b]) => b.points - a.points)
    .slice(0, 10);

  const embed = new EmbedBuilder()
    .setTitle('🏆 RANKING - JoJo Temax')
    .setColor(0xFFD700)
    .setDescription(sorted.length === 0
      ? 'Nenhum jogador ainda! Use `.start jojo` para começar!'
      : sorted.map(([, stats], i) => {
          const medals = ['🥇', '🥈', '🥉'];
          const medal = medals[i] || `${i + 1}.`;
          const accuracy = stats.totalAnswers > 0
            ? Math.round((stats.correctAnswers / stats.totalAnswers) * 100)
            : 0;
          return `${medal} **${stats.name}** — ${stats.points.toLocaleString()} pts | ✅ ${accuracy}% | 🎮 ${stats.gamesPlayed} jogos`;
        }).join('\n')
    )
    .setFooter({ text: 'WRYYYY! Isso é o poder do Muda Muda!' })
    .setTimestamp();

  return embed;
}

function getDifficultySelectMenu() {
  const select = new StringSelectMenuBuilder()
    .setCustomId('select_difficulty')
    .setPlaceholder('Escolha a dificuldade...')
    .addOptions(
      Object.entries(DIFFICULTIES).map(([value, data]) => ({
        label: data.label,
        description: data.description,
        value,
        emoji: data.emoji
      }))
    );

  return new ActionRowBuilder().addComponents(select);
}

function getAnswerButtons(options) {
  const rows = [];
  const letters = ['A', 'B', 'C', 'D'];

  // 2 botões por linha
  for (let i = 0; i < options.length; i += 2) {
    const row = new ActionRowBuilder();
    for (let j = i; j < Math.min(i + 2, options.length); j++) {
      row.addComponents(
        new ButtonBuilder()
          .setCustomId(`answer_${j}`)
          .setLabel(`${letters[j]}) ${options[j]}`)
          .setStyle(ButtonStyle.Primary)
      );
    }
    rows.push(row);
  }

  return rows;
}

function shuffleOptions(question) {
  // Embaralha as opções para não ser sempre a mesma ordem
  const shuffled = [...question.options];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

function getPartName(part) {
  const parts = {
    0: 'Geral',
    1: 'Phantom Blood',
    2: 'Battle Tendency',
    3: 'Stardust Crusaders',
    4: 'Diamond is Unbreakable',
    5: 'Golden Wind',
    6: 'Stone Ocean',
    7: 'Steel Ball Run',
    8: 'JoJolion',
    9: 'The JOJOLands'
  };
  return parts[part] || 'Geral';
}

// ==================== LÓGICA DO JOGO ====================

async function startQuestion(channelId, channel) {
  const game = activeGames.get(channelId);
  if (!game || game.finished) return;

  if (game.currentQuestionIndex >= game.questions.length) {
    await endGame(channelId, channel);
    return;
  }

  const questionData = game.questions[game.currentQuestionIndex];
  const shuffledOptions = shuffleOptions(questionData);
  game.currentOptions = shuffledOptions;
  game.currentAnswer = questionData.a;
  game.questionStartTime = Date.now();
  game.answeredUsers = new Set();

  const diffEmoji = DIFFICULTIES[game.difficulty]?.emoji || '❓';
  const partName = getPartName(questionData.part);

  const embed = new EmbedBuilder()
    .setTitle(`${diffEmoji} Pergunta ${game.currentQuestionIndex + 1}/${game.questions.length}`)
    .setDescription(`**${questionData.q}**`)
    .setColor(game.difficulty === 'easy' ? 0x00FF00 : game.difficulty === 'medium' ? 0xFFFF00 : 0xFF0000)
    .addFields(
      { name: '📚 Parte', value: partName, inline: true },
      { name: '⭐ Pontos', value: `${POINTS[questionData.difficulty] || POINTS.medium} pts`, inline: true },
      { name: '⏱️ Tempo', value: '20 segundos', inline: true }
    )
    .setFooter({ text: 'Seja o primeiro a responder e ganhe bônus! 🚀' });

  const rows = getAnswerButtons(shuffledOptions);
  const msg = await channel.send({ embeds: [embed], components: rows });
  game.currentMessage = msg;

  // Timer para acabar a pergunta
  game.timeout = setTimeout(async () => {
    if (activeGames.get(channelId)?.currentMessage?.id === msg.id) {
      await timeoutQuestion(channelId, channel, questionData);
    }
  }, TIME_LIMIT);
}

async function timeoutQuestion(channelId, channel, questionData) {
  const game = activeGames.get(channelId);
  if (!game) return;

  // Desabilita botões
  if (game.currentMessage) {
    try {
      const disabledRows = getAnswerButtons(game.currentOptions).map(row => {
        row.components.forEach(btn => {
          btn.setDisabled(true);
          if (btn.data.label && btn.data.label.includes(questionData.a)) {
            btn.setStyle(ButtonStyle.Success);
          } else {
            btn.setStyle(ButtonStyle.Secondary);
          }
        });
        return row;
      });
      await game.currentMessage.edit({ components: disabledRows });
    } catch {}
  }

  const embed = new EmbedBuilder()
    .setTitle('⏰ Tempo esgotado!')
    .setDescription(`A resposta correta era:\n**${questionData.a}**`)
    .setColor(0xFF6600);

  await channel.send({ embeds: [embed] });

  game.currentQuestionIndex++;
  await new Promise(r => setTimeout(r, 2500));
  await startQuestion(channelId, channel);
}

async function endGame(channelId, channel) {
  const game = activeGames.get(channelId);
  if (!game) return;

  game.finished = true;
  clearTimeout(game.timeout);

  // Calcula pontuações finais
  const scores = [...game.scores.entries()]
    .sort(([, a], [, b]) => b - a);

  if (scores.length > 0) {
    const winnerId = scores[0][0];
    const winnerStats = getUserStats(winnerId, game.playerNames.get(winnerId) || 'Desconhecido');
    winnerStats.wins++;
  }

  // Atualiza estatísticas globais
  for (const [userId, points] of scores) {
    const stats = getUserStats(userId, game.playerNames.get(userId) || 'Desconhecido');
    stats.points += points;
    stats.gamesPlayed++;
    if (!game.correctAnswers) game.correctAnswers = new Map();
    const correct = game.correctAnswers.get(userId) || 0;
    const total = game.totalAnswers?.get(userId) || 0;
    stats.correctAnswers += correct;
    stats.totalAnswers += total;
  }

  const embed = new EmbedBuilder()
    .setTitle('🎊 FIM DO JOGO! WRYYYY!')
    .setColor(0xFFD700)
    .setDescription(
      scores.length === 0
        ? 'Ninguém respondeu! Yare yare daze...'
        : scores.slice(0, 5).map(([userId, points], i) => {
            const medals = ['🥇', '🥈', '🥉'];
            const medal = medals[i] || `${i + 1}.`;
            const name = game.playerNames.get(userId) || 'Desconhecido';
            return `${medal} **${name}** — ${points} pts`;
          }).join('\n')
    )
    .addFields({
      name: '📊 Estatísticas',
      value: `Total de perguntas: **${game.questions.length}**\nJogadores: **${scores.length}**`,
      inline: false
    })
    .setFooter({ text: 'Use .ranking para ver o placar global!' });

  await channel.send({ embeds: [embed] });
  activeGames.delete(channelId);
}

// ==================== EVENTOS ====================

client.on('ready', () => {
  console.log(`✅ JoJo Temax online como ${client.user.tag}!`);
  client.user.setActivity('JoJo\'s Bizarre Quiz | .start jojo', { type: 2 });
});

client.on('messageCreate', async (message) => {
  if (message.author.bot) return;
  const content = message.content.toLowerCase().trim();

  // ============ .start jojo ============
  if (content === '.start jojo') {
    if (activeGames.has(message.channelId)) {
      return message.reply('⚠️ Já existe um jogo em andamento neste canal! Aguarde terminar.');
    }

    const embed = new EmbedBuilder()
      .setTitle('🎯 JoJo Temax — Quiz Bizarro!')
      .setDescription(
        '**Bem-vindo ao quiz mais bizarro do mundo!**\n\n' +
        'Escolha a dificuldade e tente responder mais rápido que todos!\n\n' +
        '🟢 **Fácil** — 100 pts por acerto\n' +
        '🟡 **Médio** — 200 pts por acerto\n' +
        '🔴 **Difícil** — 350 pts por acerto\n' +
        '⚡ **Aleatório** — Mix de todas!\n\n' +
        '🚀 **Bônus:** +50 pts por responder em menos de 5 segundos!\n' +
        '👥 Todo mundo pode responder — mais gente, mais diversão!'
      )
      .setColor(0x9B59B6)
      .setThumbnail('https://i.imgur.com/jBvS4KA.png')
      .setFooter({ text: 'Your next line is: "Eu vou ganhar esse quiz!"' });

    const row = getDifficultySelectMenu();
    await message.channel.send({ embeds: [embed], components: [row] });
    return;
  }

  // ============ .ranking ============
  if (content === '.ranking') {
    return message.channel.send({ embeds: [getRankingEmbed()] });
  }

  // ============ .stop ============
  if (content === '.stop') {
    if (!activeGames.has(message.channelId)) {
      return message.reply('Não há nenhum jogo em andamento neste canal.');
    }
    const game = activeGames.get(message.channelId);
    clearTimeout(game.timeout);
    activeGames.delete(message.channelId);
    return message.reply('🛑 Jogo encerrado! Yare yare daze...');
  }

  // ============ .ajuda / .help ============
  if (content === '.ajuda' || content === '.help') {
    const embed = new EmbedBuilder()
      .setTitle('📖 Comandos — JoJo Temax')
      .setColor(0x3498DB)
      .addFields(
        { name: '.start jojo', value: 'Inicia um novo quiz de JoJo!', inline: false },
        { name: '.ranking', value: 'Mostra o placar global dos jogadores', inline: false },
        { name: '.stop', value: 'Para o jogo atual (apenas admins)', inline: false },
        { name: '.ajuda', value: 'Mostra esta mensagem de ajuda', inline: false },
      )
      .setDescription('**JoJo Temax** — O quiz mais bizarro da sua server!\n\nSo you\'re approaching me? Então você quer aprender os comandos?')
      .setFooter({ text: 'ORA ORA ORA!' });

    return message.channel.send({ embeds: [embed] });
  }
});

// ==================== INTERAÇÕES ====================

client.on('interactionCreate', async (interaction) => {

  // ============ Seleção de dificuldade ============
  if (interaction.isStringSelectMenu() && interaction.customId === 'select_difficulty') {
    if (activeGames.has(interaction.channelId)) {
      return interaction.reply({ content: '⚠️ Já há um jogo em andamento!', ephemeral: true });
    }

    const difficulty = interaction.values[0];
    const questionPool = getQuestionsByDifficulty(difficulty);
    const selectedQuestions = questionPool.slice(0, QUESTIONS_PER_GAME);

    const game = {
      difficulty,
      questions: selectedQuestions,
      currentQuestionIndex: 0,
      scores: new Map(),
      playerNames: new Map(),
      correctAnswers: new Map(),
      totalAnswers: new Map(),
      answeredUsers: new Set(),
      currentMessage: null,
      currentOptions: [],
      currentAnswer: null,
      questionStartTime: null,
      timeout: null,
      finished: false
    };

    activeGames.set(interaction.channelId, game);

    const diffInfo = DIFFICULTIES[difficulty];
    const countInfo = difficulty === 'all'
      ? 'Mix de todas as dificuldades'
      : `${questionPool.length}+ perguntas disponíveis`;

    const startEmbed = new EmbedBuilder()
      .setTitle(`${diffInfo.emoji} Quiz ${diffInfo.label} começando!`)
      .setDescription(
        `**${QUESTIONS_PER_GAME} perguntas** de JoJo's Bizarre Adventure!\n\n` +
        `${countInfo}\n\n` +
        '⏱️ Você tem **20 segundos** por pergunta!\n' +
        '🚀 Responda em **menos de 5s** e ganhe **+50 pts bônus!**\n' +
        '👥 Todo mundo pode responder — pontos para todos que acertarem!'
      )
      .setColor(0xE74C3C)
      .setFooter({ text: 'Preparando as perguntas... IT WAS ME, DIO!' });

    await interaction.update({ embeds: [startEmbed], components: [] });

    await new Promise(r => setTimeout(r, 2000));
    await startQuestion(interaction.channelId, interaction.channel);
    return;
  }

  // ============ Resposta do quiz ============
  if (interaction.isButton() && interaction.customId.startsWith('answer_')) {
    const game = activeGames.get(interaction.channelId);
    if (!game) return interaction.reply({ content: 'Não há jogo ativo!', ephemeral: true });

    const userId = interaction.user.id;
    const username = interaction.user.displayName || interaction.user.username;

    // Registra jogador
    if (!game.playerNames.has(userId)) {
      game.playerNames.set(userId, username);
    }

    // Inicializa contadores
    if (!game.correctAnswers.has(userId)) game.correctAnswers.set(userId, 0);
    if (!game.totalAnswers.has(userId)) game.totalAnswers.set(userId, 0);

    // Verifica se já respondeu esta pergunta
    if (game.answeredUsers.has(userId)) {
      return interaction.reply({ content: '⚠️ Você já respondeu esta pergunta!', ephemeral: true });
    }

    game.answeredUsers.add(userId);
    game.totalAnswers.set(userId, game.totalAnswers.get(userId) + 1);

    const answerIndex = parseInt(interaction.customId.split('_')[1]);
    const chosenAnswer = game.currentOptions[answerIndex];
    const isCorrect = chosenAnswer === game.currentAnswer;

    if (isCorrect) {
      const questionData = game.questions[game.currentQuestionIndex];
      const basePoints = POINTS[questionData.difficulty] || POINTS.medium;
      const elapsed = Date.now() - game.questionStartTime;
      const speedBonus = elapsed < 5000 ? BONUS_SPEED : 0;
      const totalPoints = basePoints + speedBonus;

      const currentScore = game.scores.get(userId) || 0;
      game.scores.set(userId, currentScore + totalPoints);
      game.correctAnswers.set(userId, game.correctAnswers.get(userId) + 1);

      let responseMsg = `✅ **${username}** acertou! +**${totalPoints} pts**`;
      if (speedBonus > 0) responseMsg += ` ⚡ *(incluindo +${speedBonus} de velocidade!)*`;

      await interaction.reply({ content: responseMsg });
    } else {
      await interaction.reply({
        content: `❌ **${username}** errou! A resposta correta era: **${game.currentAnswer}**`,
        ephemeral: false
      });
    }

    // Verifica se todos responderam — não, todo mundo pode responder, então só avança no timeout
  }
});

// Token do bot
const TOKEN = process.env.DISCORD_TOKEN;
if (!TOKEN) {
  console.error('❌ Erro: DISCORD_TOKEN não definido nas variáveis de ambiente!');
  process.exit(1);
}

client.login(TOKEN);
