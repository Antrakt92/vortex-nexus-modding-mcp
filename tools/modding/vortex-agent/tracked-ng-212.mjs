import path from 'node:path';
import {isDeepStrictEqual as same} from 'node:util';
export function isPatchedNG212(plan){
 const row=plan?.rows?.[0],s=row?.selection;
 return plan?.schema==='tracked-owner-patched-launch/1' && plan.appVersion==='2.12.0'
   && plan.gameId==='cyberpunk2077' && Array.isArray(plan.rows) && plan.rows.length===1
   && typeof plan.patchedPayloadFile==='string' && path.isAbsolute(plan.patchedPayloadFile)
   && path.basename(plan.patchedPayloadFile)==='PATCHED-PAYLOAD.json'
   && plan.patchedPayloadSHA256==='dc8d9737bc8e988ecd7b7f997c2c13e6c6e433b5d349c20307e643ea5a0cf6b1' && row?.format==='zip'
   && s?.nexusModId===15043 && s.nexusFileId===191786 && s.version==='1.5.0'
   && s.size===4446116 && s.md5==='34d54e6e9d200af4b61e3f8ac87a29c8' && row.archiveSHA256==='7444ca60764f5841fcd748339a0a3b4bdcdd4cd41da4f07ac1bbbc1f41d9a3f0'
   && same(row.files,files) && same(row.collectionInstallSpec,spec);
}

const files=[
  {"path": "red4ext/plugins/NewGamePlus/LICENSE", "bytes": 35813, "sha256": "0db2bf1e663e02599e44315945059e111473c88f0e54f00ac4490f73c71ef456"},
  {"path": "red4ext/plugins/NewGamePlus/NewGamePlus.archive", "bytes": 3977216, "sha256": "ba28f393bdae8c96e1e9fc650b85fc1225086f899675c8ffc464eebea6d8f278"},
  {"path": "red4ext/plugins/NewGamePlus/NewGamePlus.archive.xl", "bytes": 534, "sha256": "6840d48925a1aec15efec1bbd105c2017e2811cb353f6109425690c693b3138c"},
  {"path": "red4ext/plugins/NewGamePlus/NewGamePlus.dll", "bytes": 1142272, "sha256": "32fd01e0e4b0c3734db79495e5f29e3367bf1589008ee7972a0c4e03d233e82e"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/ConfigStub.reds", "bytes": 99, "sha256": "de882f37d32433db381df6d97a299f274cc51019b7415953248b7d8d7c84e0b4"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/NGPlusEnemyBuffSystem.reds", "bytes": 7357, "sha256": "97f2057657b324c0c68272465f018df93699d11079012b72aa21276e1b731722"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/NGPlusModSettings.reds", "bytes": 8284, "sha256": "9a7877f0f22819ceca62aa02338b47e60d8298a8788fac08504fed0f9cdbf940"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NewGamePlusSystem.reds", "bytes": 6570, "sha256": "7767a9449d27d7abecc66cfe3d54e618043567b2f37900557f101876dd7c733e"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusBugfixing.reds", "bytes": 2887, "sha256": "e5e0ac5a2b59d4f35cb011f1b937b555694d886faec17f9267a6e1c92328f0da"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusButtonAdder.reds", "bytes": 1761, "sha256": "282bd08523e2d258c8a5274260d36f4536a3803c80229c3d88f13826cfbc78bb"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusCharacterInitialStats.reds", "bytes": 13692, "sha256": "f05655acd094119d797a4d4c0949773b5036151ec26c3446c7227a860f83b5b9"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusCraftBook.reds", "bytes": 1197, "sha256": "7e45bf160cc3c4dfcced02f219547c7ffbcc7b94836504fe4e80aa7caff49778"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusItemStatDebug.reds", "bytes": 9155, "sha256": "b38511919f153273fbf2ed45d418df2cc55c8dd58d347f6cadf37cf3a41bcfcb"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusOnReadyForEquipment.reds", "bytes": 33013, "sha256": "5fdccc7118cec0a3b5cfe287fef4f1c9c09df94de9d59f5395ee7aa7096df01d"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusPlayerDevelopmentData.reds", "bytes": 11810, "sha256": "fd65d01d1c54d7ce5daae3274feb044b141e2d3bc80dac43739ac84086feea67"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusQ101StartHelper.reds", "bytes": 1626, "sha256": "a6e7591aebe39d9cbb1c38919319acc03b050704ead7effd913ccaeacda1f428"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusRecipeFixer.reds", "bytes": 4195, "sha256": "33e78af64c5c1692f7193e023e540fdb93bf5d9a894104b06ba820c63183569a"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusRipperdocTutorialFixer.reds", "bytes": 17170, "sha256": "fc718c7989ce7499eebf3c9c9b8abfab2eee4efa9513757dbf42b902617fb936"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusScannerFixer.reds", "bytes": 2839, "sha256": "8cab02139233a0dfdc93cd2ea6ad0224089ead5bafd5fec679b4966b41d9cd6a"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/NGPlusStartNewGameReplacer.reds", "bytes": 1208, "sha256": "de28c30b2da4302a9648e3516c27978ab19f52b50ddcf97b594d06b59d22a2f6"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusController.reds", "bytes": 8955, "sha256": "9b08bf2339be11e7c3e632f0e44f7e1962a02c8a89f882c8e5f7fc200df2c3f4"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusExpansionNewGameMenuAdditions.reds", "bytes": 4148, "sha256": "9f8185e9c17bfbeabd2fb4cb5fc93be1c4c51d32f255a0abcc851c7c5ef86bb6"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusGameDefinitionSelector.reds", "bytes": 7027, "sha256": "202829c1932fe84304bc864f28c0fe58157461943e0e174fa2af4201e1165add"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusLoadListItem.reds", "bytes": 3578, "sha256": "63107af483310478997f4d08f190fdbaae39b5206712c81fedf83c65438b9c7f"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusScenarioPOC.reds", "bytes": 8129, "sha256": "85862ea44dd7a6e3ffd53577bac8c0453b5943d532d1d0639d5abeacbb950d7f"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusScenarioRegistrar.reds", "bytes": 3168, "sha256": "705ec8b0521cc65e49a49e0495f9b4d28816800c3cfea34f9543ab152e4fd291"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusStandaloneGameDefinitionSelector.reds", "bytes": 6359, "sha256": "edd7fe18bfad40eb113e6f81db91e109e0a400f966f1c0a5226f8cd2d02c8b51"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Tests/NGPlusEncounterTests.reds", "bytes": 3619, "sha256": "3cb9c68340976d4c411c0e2bdc6144e15e2ab80489a12ebd574a92e00d4484a1"},
  {"path": "red4ext/plugins/NewGamePlus/redscript/Vehicle/NGPlusVehicleSystem.reds", "bytes": 9305, "sha256": "9d985b2003359408013ff7c5c57626284b3f89b3646302ad3cf50c4c037d4841"},
  {"path": "red4ext/plugins/NewGamePlus/THIRDPARTY_LICENSES", "bytes": 21907, "sha256": "1b906268d16920c94798f43deba99c6000f1ebf44c46bafd1fbe80bee89ae94a"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_AbilityPackages.yaml", "bytes": 1521, "sha256": "9ef201dde9f159322aa5ebcb730c8c89165115525ec4a4f0045dc5bb7ee731c3"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_FastSoloBoss.yaml", "bytes": 10354, "sha256": "263d7d100a7cc53655eaf6b2e322966acffce73ee7780c8516449c401bf1209e"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_MaelstromPunchyMooks.yaml", "bytes": 1819, "sha256": "9a6552abdcbb1f16939d849bb9fb771a51b4ab7c6b8a97501cfcdc25df21679e"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_MilitechShootyMooks.yaml", "bytes": 1741, "sha256": "eb887950875fd4901e07868ce0b29bf44c98d7772986d44f37c9fea4af473b9d"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_NetrunnerBoss.yaml", "bytes": 10555, "sha256": "7b58707743d4c6505102f70e50c688aa3b108a516cd58c8b5fcda0a9fe4cdeb6"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_Sickness.yaml", "bytes": 305, "sha256": "2caf7dc52465d0d515faed27472a95a878b9ae01efdd8d9febe2cf03b0b0818f"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_SniperBoss.yaml", "bytes": 8355, "sha256": "4bad0624554948368616e23d6805461242c99f27d4ee99c85cea3eccfdf279a7"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_StandaloneClothes.yaml", "bytes": 3668, "sha256": "8b1bba25864a0885a4fbe05b02738fb92ac93c50b278aad9ceb0667c7c17cb31"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_StrongSoloBoss.yaml", "bytes": 6534, "sha256": "694bbc4c8c3f6c453ac10dc928f082ba925dd62e991054d41bbe803b046cb0d1"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_Utils.yaml", "bytes": 5305, "sha256": "bac656685067bbb321cf71588c404bbc160a572e3cb0e4fd7848889bda5f1cba"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_VariousNetrunnerMooks.yaml", "bytes": 1884, "sha256": "16d9598d60d784fa3e6fbc1c5ed20ea07eb2f6e0d64ffd27a417d1f674bf7159"},
  {"path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_WellesBoss.yaml", "bytes": 5290, "sha256": "9219ee54f89030c10d49c43f2319437a5132ce303b97ef48ad1d2b580e62adcb"}
];
const spec={
  "patches": {
    "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/NGPlusModSettings.reds": "E64DD6B6"
  },
  "fileList": [
    {
      "path": "red4ext/plugins/NewGamePlus/LICENSE",
      "md5": "afa8ca4047d187ed5ed496aee32e6f76"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/NewGamePlus.archive",
      "md5": "31af6f40e29e6dd0d36aa0b0aed9ae85"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/NewGamePlus.archive.xl",
      "md5": "c05daf802b164b063271d3c600f53861"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/NewGamePlus.dll",
      "md5": "4ec4a51f6c7cf89f71ce33d46ff7885e"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/ConfigStub.reds",
      "md5": "8f8b0425791b0e3a926d90ea0673a538"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/NGPlusEnemyBuffSystem.reds",
      "md5": "22bdfcc19d76fdd5a0ee68486a54ec54"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/DifficultyAdjustment/NGPlusModSettings.reds",
      "md5": "df110c0d55bcb8424c1fdef10dc3a0ff"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NewGamePlusSystem.reds",
      "md5": "890ff71896871622498cd75161fd2c61"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusBugfixing.reds",
      "md5": "ec69aa9cff4480ce4804bbaa52686fc1"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusButtonAdder.reds",
      "md5": "4c5646b2c343582c1402e012d6f7fa1c"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusCharacterInitialStats.reds",
      "md5": "0be302d8d49c781c6b04d74727fabcda"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusCraftBook.reds",
      "md5": "fccdf7673970fc7ca055a7d971248f40"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusItemStatDebug.reds",
      "md5": "a5533666d8eed9f8a552fd5df3e860a7"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusOnReadyForEquipment.reds",
      "md5": "77207576bd41c4d488922ffd1686190e"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusPlayerDevelopmentData.reds",
      "md5": "84bbfb750bb6216391d9fdc1877f1a8e"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusQ101StartHelper.reds",
      "md5": "7932978e68183a5ff3f602195fa89fb8"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusRecipeFixer.reds",
      "md5": "accdb5d86b27a55b510ba4f70984677e"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusRipperdocTutorialFixer.reds",
      "md5": "3348fc0c655585513595e416669d4859"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusScannerFixer.reds",
      "md5": "ec0873cdbd6d1265ebb1fb33154833ac"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/NGPlusStartNewGameReplacer.reds",
      "md5": "14bf4e7a4fb475933c9854f7920cb0ac"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusController.reds",
      "md5": "1d0bed746b8f7c72e21819cbbfd23a61"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusExpansionNewGameMenuAdditions.reds",
      "md5": "5b5e5a97cb87389cb819a8a92f3d8ea9"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusGameDefinitionSelector.reds",
      "md5": "1252e8d2ad39e1d010f73905a5baf4c2"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusLoadListItem.reds",
      "md5": "3478e9b5efb5b91b3684f60fd244a7b6"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusScenarioPOC.reds",
      "md5": "00fd73d0e3faf3ef73a76b6b1231deef"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusScenarioRegistrar.reds",
      "md5": "22943ca73d9254f33bfa01c9177884b8"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Scenario/NGPlusStandaloneGameDefinitionSelector.reds",
      "md5": "f72df2635b43178e98f64d82861bdf54"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Tests/NGPlusEncounterTests.reds",
      "md5": "065dc862dae795286d2d2b30cee0790b"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/redscript/Vehicle/NGPlusVehicleSystem.reds",
      "md5": "f00f9ba83edaef787872f0a3186933c4"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/THIRDPARTY_LICENSES",
      "md5": "c2fee82a0b34dccfe40adbbb79dd8cae"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_AbilityPackages.yaml",
      "md5": "e6bf9698641bb595c220b4fb425c9ddf"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_FastSoloBoss.yaml",
      "md5": "b9015a5ce4ad14e29677b3e6dc38915e"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_MaelstromPunchyMooks.yaml",
      "md5": "864ea8bd93f34016bbea2382bc7216ca"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_MilitechShootyMooks.yaml",
      "md5": "49035fa75cba9ff21f3b1d73c3f2b645"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_NetrunnerBoss.yaml",
      "md5": "b5ceb499848bb2632538b3fb94f59e43"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_Sickness.yaml",
      "md5": "ece08dbb4d15394cee876bdbe6811cac"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_SniperBoss.yaml",
      "md5": "fb2bb6c86b746206a0a3f498317cf3e1"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_StandaloneClothes.yaml",
      "md5": "20039dd50070f546e456889d9d846b27"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_StrongSoloBoss.yaml",
      "md5": "6dc24767aa32d2d47150f80bc877ab3b"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_Utils.yaml",
      "md5": "1e1dcd9140c47394f268f64c17b26741"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_VariousNetrunnerMooks.yaml",
      "md5": "2a038f9dad53ffd29e5c6a1f40e0f95c"
    },
    {
      "path": "red4ext/plugins/NewGamePlus/tweaks/NGPlus_WellesBoss.yaml",
      "md5": "761cfa630adace29e02edaf07102d73a"
    }
  ]
};
