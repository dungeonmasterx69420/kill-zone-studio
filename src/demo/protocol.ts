// GoldSrc protocol 48 constants: server message numbers, temp entity sizes, demo frame layout.

export const SVC_NAMES: Record<number, string> = {
  0: 'bad', 1: 'nop', 2: 'disconnect', 3: 'event', 4: 'version', 5: 'setview', 6: 'sound', 7: 'time',
  8: 'print', 9: 'stufftext', 10: 'setangle', 11: 'serverinfo', 12: 'lightstyle', 13: 'updateuserinfo',
  14: 'deltadescription', 15: 'clientdata', 16: 'stopsound', 17: 'pings', 18: 'particle', 19: 'damage',
  20: 'spawnstatic', 21: 'event_reliable', 22: 'spawnbaseline', 23: 'temp_entity', 24: 'setpause',
  25: 'signonnum', 26: 'centerprint', 27: 'killedmonster', 28: 'foundsecret', 29: 'spawnstaticsound',
  30: 'intermission', 31: 'finale', 32: 'cdtrack', 33: 'restore', 34: 'cutscene', 35: 'weaponanim',
  36: 'decalname', 37: 'roomtype', 38: 'addangle', 39: 'newusermsg', 40: 'packetentities',
  41: 'deltapacketentities', 42: 'choke', 43: 'resourcelist', 44: 'newmovevars', 45: 'resourcerequest',
  46: 'customization', 47: 'crosshairangle', 48: 'soundfade', 49: 'filetxferfailed', 50: 'hltv',
  51: 'director', 52: 'voiceinit', 53: 'voicedata', 54: 'sendextrainfo', 55: 'timescale',
  56: 'resourcelocation', 57: 'sendcvarvalue', 58: 'sendcvarvalue2',
};

/** Temp entity payload size in bytes after the type byte; -1 = variable (handled in code). */
export const TE_SIZE: Record<number, number> = {
  0: 24,   // BEAMPOINTS
  1: 20,   // BEAMENTPOINT
  2: 6,    // GUNSHOT
  3: 11,   // EXPLOSION
  4: 6,    // TAREXPLOSION
  5: 10,   // SMOKE
  6: 12,   // TRACER
  7: 17,   // LIGHTNING
  8: 16,   // BEAMENTS
  9: 6,    // SPARKS
  10: 6,   // LAVASPLASH
  11: 6,   // TELEPORT
  12: 8,   // EXPLOSION2
  13: -1,  // BSPDECAL: 10, +2 when the entity index is not 0
  14: 9,   // IMPLOSION
  15: 19,  // SPRITETRAIL
  17: 10,  // SPRITE
  18: 16,  // BEAMSPRITE
  19: 24,  // BEAMTORUS
  20: 24,  // BEAMDISK
  21: 24,  // BEAMCYLINDER
  22: 10,  // BEAMFOLLOW
  23: 11,  // GLOWSPRITE
  24: 16,  // BEAMRING
  25: 19,  // STREAK_SPLASH
  27: 12,  // DLIGHT
  28: 16,  // ELIGHT
  29: -1,  // TEXTMESSAGE
  30: 17,  // LINE
  31: 17,  // BOX
  99: 2,   // KILLBEAM
  100: 10, // LARGEFUNNEL
  101: 14, // BLOODSTREAM
  102: 12, // SHOWLINE
  103: 14, // BLOOD
  104: 9,  // DECAL
  105: 5,  // FIZZ
  106: 17, // MODEL
  107: 13, // EXPLODEMODEL
  108: 24, // BREAKMODEL
  109: 9,  // GUNSHOTDECAL
  110: 17, // SPRITE_SPRAY
  111: 7,  // ARMOR_RICOCHET
  112: 10, // PLAYERDECAL
  113: 19, // BUBBLES
  114: 19, // BUBBLETRAIL
  115: 12, // BLOODSPRITE
  116: 7,  // WORLDDECAL
  117: 7,  // WORLDDECALHIGH
  118: 9,  // DECALHIGH
  119: 16, // PROJECTILE
  120: 18, // SPRAY
  121: 5,  // PLAYERSPRITES
  122: 10, // PARTICLEBURST
  123: 13, // FIREFIELD
  124: 7,  // PLAYERATTACHMENT
  125: 1,  // KILLPLAYERATTACHMENTS
  126: 18, // MULTIGUNSHOT
  127: 15, // USERTRACER
};

// demo info block (436 bytes) offsets, from the start of the block
export const INFO_SIZE = 436;
export const SEQINFO_SIZE = 28;
export const RP = 4;                 // ref_params start
export const RP_VIEWORG = RP + 0;
export const RP_VIEWANGLES = RP + 12;
export const RP_FRAMETIME = RP + 60;
export const RP_TIME = RP + 64;
export const RP_INTERMISSION = RP + 68;
export const RP_PAUSED = RP + 72;
export const RP_SPECTATOR = RP + 76;
export const RP_ONGROUND = RP + 80;
export const RP_WATERLEVEL = RP + 84;
export const RP_SIMVEL = RP + 88;
export const RP_SIMORG = RP + 100;
export const RP_VIEWHEIGHT = RP + 112;
export const RP_CL_VIEWANGLES = RP + 128;
export const RP_HEALTH = RP + 140;
export const RP_PUNCH = RP + 160;
export const RP_MAXCLIENTS = RP + 172;
export const RP_VIEWENTITY = RP + 176;
export const RP_PLAYERNUM = RP + 180;
export const UCMD = RP + 232;        // usercmd_t
export const UCMD_BUTTONS = UCMD + 30;
export const INFO_VIEWMODEL = 432;

// resource types (svc_resourcelist)
export const RT_SOUND = 0;
export const RT_SKIN = 1;
export const RT_MODEL = 2;
export const RT_DECAL = 3;
export const RT_GENERIC = 4;
export const RT_EVENTSCRIPT = 5;
export const RT_WORLD = 6;
