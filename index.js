// manager Discord Bot — Discord.js v14
// Render environment variable: TOKEN
// Enable Message Content Intent in Discord Developer Portal.

const {
  Client,
  GatewayIntentBits,
  Partials,
  EmbedBuilder,
  PermissionsBitField,
  ActionRowBuilder,
  StringSelectMenuBuilder,
  ActivityType
} = require('discord.js');
const {
  joinVoiceChannel,
  VoiceConnectionStatus,
  entersState
} = require('@discordjs/voice');
const express = require('express');

const TOKEN = process.env.TOKEN;
const PREFIX = '.';
const PORT = Number(process.env.PORT) || 3000;
const COOLDOWN_MS = 3000;
const MAX_TIMEOUT_MINUTES = 28 * 24 * 60;

if (!TOKEN) {
  console.error('Missing TOKEN. Add TOKEN in Render → Environment.');
  process.exit(1);
}

// Render health-check web server
const app = express();
app.get('/', (_req, res) => res.status(200).send('manager bot is running.'));
app.get('/health', (_req, res) => {
  res.status(client.isReady() ? 200 : 503).json({
    status: client.isReady() ? 'ready' : 'starting',
    bot: client.user?.tag || null
  });
});

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.MessageContent,
    GatewayIntentBits.GuildVoiceStates
  ],
  partials: [Partials.Message, Partials.Channel]
});

const afkUsers = new Map();
const cooldowns = new Map();
const snipedMessages = new Map();
const voiceConnections = new Map();

const COLORS = {
  main: 0x5865F2,
  success: 0x57F287,
  warning: 0xFEE75C,
  error: 0xED4245
};

function clean(value, limit = 1000) {
  return String(value ?? '')
    .replace(/```/g, "'''")
    .slice(0, limit) || '(No text)';
}

function isAdmin(member) {
  return Boolean(member?.permissions?.has(PermissionsBitField.Flags.Administrator));
}

async function safeReply(message, content) {
  return message.reply({
    content,
    allowedMentions: { repliedUser: false }
  }).catch(error => {
    console.error('Could not send reply:', error.message);
    return null;
  });
}

app.listen(PORT, '0.0.0.0', () => {
  console.log(`Web server listening on port ${PORT}`);
});

client.once('ready', () => {
  console.log(`Logged in as ${client.user.tag}`);
  console.log(`Prefix: ${PREFIX}`);
  client.user.setPresence({
    activities: [{ name: `${PREFIX}helps | manager`, type: ActivityType.Watching }],
    status: 'online'
  });
});

client.on('error', error => console.error('Discord client error:', error));

// Cache the latest deleted message in each channel.
client.on('messageDelete', async message => {
  try {
    if (message.partial) {
      message = await message.fetch().catch(() => message);
    }
    if (!message.guild || message.author?.bot) return;

    snipedMessages.set(message.channel.id, {
      content: message.content || '',
      author: message.author?.tag || 'Unknown user',
      image: message.attachments?.first()?.url || null,
      time: message.createdTimestamp || Date.now()
    });
  } catch (error) {
    console.error('Snipe capture error:', error);
  }
});

client.on('messageCreate', async message => {
  try {
    if (!message.guild || message.author.bot || !message.member) return;

    // Remove AFK when the AFK member sends a message.
    if (afkUsers.has(message.author.id)) {
      afkUsers.delete(message.author.id);
      const returnMessage = await message.channel.send({
        embeds: [
          new EmbedBuilder()
            .setColor(COLORS.success)
            .setDescription(`👋 **WELCOME BACK, ${clean(message.author.username, 80).toUpperCase()}!**\n\nYour AFK status has been removed.`)
        ],
        allowedMentions: { parse: [] }
      }).catch(() => null);

      if (returnMessage) {
        setTimeout(() => returnMessage.delete().catch(() => {}), 5000);
      }
    }

    // Notify about mentioned AFK members and attempt an AFK DM alert.
    for (const user of message.mentions.users.values()) {
      const data = afkUsers.get(user.id);
      if (!data) continue;

      const minutes = Math.floor((Date.now() - data.time) / 60000);
      const afkEmbed = new EmbedBuilder()
        .setColor(COLORS.warning)
        .setTitle('💤 USER IS CURRENTLY AFK')
        .setDescription(`**${clean(user.username, 80)}** is away right now.`)
        .addFields(
          { name: '📌 REASON', value: clean(data.reason, 900), inline: true },
          { name: '⏳ AWAY FOR', value: `${minutes} minute(s)`, inline: true }
        )
        .setTimestamp();

      const notice = await message.reply({
        embeds: [afkEmbed],
        allowedMentions: { repliedUser: false }
      }).catch(() => null);

      if (notice) setTimeout(() => notice.delete().catch(() => {}), 60000);

      const dmEmbed = new EmbedBuilder()
        .setColor(COLORS.warning)
        .setTitle('🔔 AFK MENTION ALERT')
        .setDescription(
          `**Server:** ${clean(message.guild.name, 100)}\n` +
          `**Mentioned by:** ${clean(message.author.tag, 100)}\n` +
          `**Channel:** #${clean(message.channel.name || 'unknown', 100)}\n\n` +
          `**Message:**\n${clean(message.content, 1200)}`
        )
        .setTimestamp();

      await user.send({ embeds: [dmEmbed] }).catch(() => {
        console.log(`Could not DM AFK member ${user.tag}; DMs may be closed.`);
      });
    }

    const content = message.content.trim();
    if (!content.startsWith(PREFIX)) return;

    const parsed = content.slice(PREFIX.length).trim();
    if (!parsed) return;

    const parts = parsed.split(/\s+/);
    const command = (parts.shift() || '').toLowerCase();
    const args = parts;

    const validCommands = new Set([
      'helps', 'help', 'afk', 'av', 'vc', 't',
      'poll', 'snipe', 'serverinfo'
    ]);
    if (!validCommands.has(command)) return;

    // 3-second cooldown per user and command.
    const cooldownKey = `${command}:${message.author.id}`;
    const now = Date.now();
    const lastUsed = cooldowns.get(cooldownKey) || 0;
    const remaining = COOLDOWN_MS - (now - lastUsed);

    if (remaining > 0) {
      return safeReply(
        message,
        `⏳ Please wait **${(remaining / 1000).toFixed(1)}s** before using \`${PREFIX}${command}\` again.`
      );
    }
    cooldowns.set(cooldownKey, now);

    // HELP MENU
    if (command === 'helps' || command === 'help') {
      const menu = new StringSelectMenuBuilder()
        .setCustomId(`manager_help_${message.author.id}`)
        .setPlaceholder('📂 EXPLORE COMMAND DASHBOARD')
        .addOptions([
          { label: 'AFK System', description: 'Set your AFK status and reason', value: 'afk', emoji: '💤' },
          { label: 'User Avatar (.av)', description: 'View your or another member avatar', value: 'av', emoji: '🖼️' },
          { label: 'Voice Channel (.vc)', description: 'Join your current voice channel (Admin)', value: 'vc', emoji: '🔊' },
          { label: 'Timeout User (.t)', description: 'Timeout a member (Admin)', value: 'timeout', emoji: '🔨' },
          { label: 'Server Poll (.poll)', description: 'Create a yes/no reaction poll', value: 'poll', emoji: '📊' },
          { label: 'Snipe (.snipe)', description: 'Show latest deleted message in this channel', value: 'snipe', emoji: '🎯' },
          { label: 'Server Info', description: 'Display server information', value: 'serverinfo', emoji: '🏰' }
        ]);

      const helpEmbed = new EmbedBuilder()
        .setColor(COLORS.main)
        .setTitle('🌙 INTERACTIVE COMMAND DASHBOARD')
        .setDescription(
          `**Prefix:** \`${PREFIX}\`\n\n` +
          '`.afk [reason]`\n' +
          '`.av [@user]`\n' +
          '`.vc` — Administrator only\n' +
          '`.t @user [minutes] [reason]` — Administrator only\n' +
          '`.poll [question]`\n' +
          '`.snipe`\n' +
          '`.serverinfo`\n\n' +
          'Select a command below to see its details.'
        );

      const sent = await message.reply({
        embeds: [helpEmbed],
        components: [new ActionRowBuilder().addComponents(menu)],
        allowedMentions: { repliedUser: false }
      });

      const collector = sent.createMessageComponentCollector({
        time: 60000,
        filter: interaction => interaction.customId === `manager_help_${message.author.id}`
      });

      collector.on('collect', async interaction => {
        if (interaction.user.id !== message.author.id) {
          return interaction.reply({
            content: '❌ This help menu is not for you.',
            ephemeral: true
          }).catch(() => {});
        }

        const descriptions = {
          afk: '`.afk [reason]` — Set your AFK status. When someone mentions you, the bot posts a notice and attempts to DM you an alert.',
          av: '`.av [@user]` — Display your avatar or the mentioned member’s avatar.',
          vc: '`.vc` — Join the voice channel you are currently in. Administrator permission required.',
          timeout: '`.t @user [minutes] [reason]` — Timeout a member. Administrator permission required.',
          poll: '`.poll [question]` — Create a poll with 👍 and 👎 reactions.',
          snipe: '`.snipe` — Show the latest deleted message captured in this channel.',
          serverinfo: '`.serverinfo` — Show the server owner, member count, creation date and channel count.'
        };

        await interaction.reply({
          content: descriptions[interaction.values[0]] || 'Command information unavailable.',
          ephemeral: true
        }).catch(error => console.error('Help menu interaction error:', error));
      });

      collector.on('end', () => {
        sent.edit({ components: [] }).catch(() => {});
      });
      return;
    }

    // AFK
    if (command === 'afk') {
      const reason = clean(args.join(' ') || 'AFK', 500);
      afkUsers.set(message.author.id, { reason, time: Date.now() });

      const embed = new EmbedBuilder()
        .setColor(COLORS.main)
        .setDescription(`💤 **${clean(message.author.username, 80)}**, your AFK status is enabled.\n**Reason:** ${reason}`);

      return message.reply({
        embeds: [embed],
        allowedMentions: { repliedUser: false }
      }).catch(() => {});
    }

    // AVATAR
    if (command === 'av') {
      const target = message.mentions.users.first() || message.author;
      const embed = new EmbedBuilder()
        .setColor(COLORS.main)
        .setTitle(`${clean(target.username, 80)}'s Avatar`)
        .setImage(target.displayAvatarURL({ size: 1024 }));

      return message.reply({
        embeds: [embed],
        allowedMentions: { repliedUser: false }
      }).catch(() => {});
    }

    // VOICE CHANNEL JOIN
    if (command === 'vc') {
      if (!isAdmin(message.member)) {
        return safeReply(message, '❌ You need **Administrator** permission to use `.vc`.');
      }

      const channel = message.member.voice.channel;
      if (!channel) {
        return safeReply(message, '🔊 Join a voice channel first, then use `.vc`.');
      }

      const botMember = message.guild.members.me;
      const channelPermissions = channel.permissionsFor(botMember);
      if (!channelPermissions?.has([
        PermissionsBitField.Flags.ViewChannel,
        PermissionsBitField.Flags.Connect
      ])) {
        return safeReply(message, '❌ I need **View Channel** and **Connect** permissions in that voice channel.');
      }

      try {
        const oldConnection = voiceConnections.get(message.guild.id);
        if (oldConnection) oldConnection.destroy();

        const connection = joinVoiceChannel({
          channelId: channel.id,
          guildId: message.guild.id,
          adapterCreator: message.guild.voiceAdapterCreator,
          selfDeaf: true
        });

        voiceConnections.set(message.guild.id, connection);
        connection.on('error', error => console.error('Voice connection error:', error));

        await entersState(connection, VoiceConnectionStatus.Ready, 20000);

        return message.reply({
          embeds: [new EmbedBuilder().setColor(COLORS.success)
            .setDescription(`🔊 Successfully joined **${clean(channel.name, 100)}**.`)],
          allowedMentions: { repliedUser: false }
        }).catch(() => {});
      } catch (error) {
        console.error('Voice join failed:', error);
        voiceConnections.get(message.guild.id)?.destroy();
        voiceConnections.delete(message.guild.id);
        return safeReply(message, '❌ Could not join voice. Check Connect permission and Render logs.');
      }
    }

    // TIMEOUT
    if (command === 't') {
      if (!isAdmin(message.member)) {
        return safeReply(message, '❌ You need **Administrator** permission to use `.t`.');
      }

      const target = message.mentions.members.first();
      if (!target) {
        return safeReply(message, 'Usage: `.t @user [minutes] [reason]`');
      }
      if (target.id === message.author.id || target.id === client.user.id) {
        return safeReply(message, '❌ You cannot timeout yourself or the bot.');
      }
      if (!target.moderatable) {
        return safeReply(message, '❌ I cannot timeout this member. Check **Moderate Members** permission and role hierarchy.');
      }

      const durationMinutes = args[1] === undefined ? 10 : Number(args[1]);
      if (!Number.isInteger(durationMinutes) || durationMinutes < 1 || durationMinutes > MAX_TIMEOUT_MINUTES) {
        return safeReply(message, `❌ Duration must be a whole number from 1 to ${MAX_TIMEOUT_MINUTES} minutes.`);
      }

      const reason = clean(args.slice(2).join(' ') || 'No reason provided', 500);

      try {
        await target.timeout(durationMinutes * 60 * 1000, reason);

        const dmEmbed = new EmbedBuilder()
          .setColor(COLORS.error)
          .setTitle('MODERATION ACTION NOTICE')
          .setDescription(
            `**Server:** ${clean(message.guild.name, 100)}\n` +
            `**Duration:** ${durationMinutes} minutes\n` +
            `**Reason:** ${reason}`
          )
          .setTimestamp();

        await target.send({ embeds: [dmEmbed] }).catch(() => {
          console.log(`Could not DM timed-out member ${target.user.tag}.`);
        });

        const successEmbed = new EmbedBuilder()
          .setColor(COLORS.success)
          .setDescription(`✅ Successfully timed out **${clean(target.user.tag, 100)}** for **${durationMinutes} minute(s)**.\n**Reason:** ${reason}`);

        return message.reply({
          embeds: [successEmbed],
          allowedMentions: { repliedUser: false }
        }).catch(() => {});
      } catch (error) {
        console.error('Timeout command failed:', error);
        return safeReply(message, '❌ Timeout failed. Check **Moderate Members** permission and make sure the bot role is above the target member.');
      }
    }

    // POLL
    if (command === 'poll') {
      const question = args.join(' ').slice(0, 4000);
      if (!question) return safeReply(message, 'Usage: `.poll [your question]`');

      const pollEmbed = new EmbedBuilder()
        .setColor(COLORS.main)
        .setTitle('📊 SERVER POLL')
        .setDescription(`> 📢 ${question}`)
        .setFooter({ text: `Poll created by ${message.author.tag}` })
        .setTimestamp();

      const pollMessage = await message.channel.send({
        embeds: [pollEmbed],
        allowedMentions: { parse: [] }
      }).catch(error => {
        console.error('Poll send error:', error);
        return null;
      });

      if (pollMessage) {
        await pollMessage.react('👍').catch(error => console.error('👍 reaction failed:', error.message));
        await pollMessage.react('👎').catch(error => console.error('👎 reaction failed:', error.message));
      }
      return;
    }

    // SNIPE
    if (command === 'snipe') {
      const sniped = snipedMessages.get(message.channel.id);
      if (!sniped) {
        return safeReply(message, '❌ No recently deleted message was captured in this channel.');
      }

      const embed = new EmbedBuilder()
        .setColor(COLORS.main)
        .setTitle('🎯 SNIPED MESSAGE')
        .addFields(
          { name: '👤 Author', value: clean(sniped.author, 200), inline: true },
          { name: '💬 Content', value: clean(sniped.content, 1000), inline: false }
        )
        .setTimestamp(sniped.time);

      if (sniped.image) embed.setImage(sniped.image);

      return message.reply({
        embeds: [embed],
        allowedMentions: { repliedUser: false }
      }).catch(() => {});
    }

    // SERVER INFO
    if (command === 'serverinfo') {
      const guild = message.guild;
      const embed = new EmbedBuilder()
        .setColor(COLORS.main)
        .setTitle(`🏰 SERVER INFORMATION: ${clean(guild.name, 180)}`)
        .setThumbnail(guild.iconURL({ size: 256 }))
        .addFields(
          { name: '👑 OWNER', value: `<@${guild.ownerId}>`, inline: true },
          { name: '👥 MEMBERS', value: String(guild.memberCount), inline: true },
          { name: '📅 CREATED', value: `<t:${Math.floor(guild.createdTimestamp / 1000)}:R>`, inline: true },
          { name: '💬 CHANNELS', value: String(guild.channels.cache.size), inline: true }
        )
        .setTimestamp();

      return message.reply({
        embeds: [embed],
        allowedMentions: { repliedUser: false }
      }).catch(() => {});
    }
  } catch (error) {
    console.error('messageCreate handler error:', error);
    await safeReply(message, '❌ An unexpected error occurred. Check the Render logs.');
  }
});

process.on('unhandledRejection', error => {
  console.error('Unhandled promise rejection:', error);
});

client.login(TOKEN).catch(error => {
  console.error('Discord login failed. Check TOKEN and bot configuration:', error);
  process.exit(1);
});
