import type { PolicyDocument } from './policyTypes';

/*
 * The privacy policy in English. Facts behind every sentence: docs/design/33-privacy-audit.md. A change of
 * meaning here needs the same change in privacy.pt-BR.ts, a new version and date in privacyPolicy.ts, and
 * the audit updated. Conventions for links and `{values}`: policyTypes.ts.
 */
export const privacyEn: PolicyDocument = {
  locale: 'en',
  summary: {
    title: 'In short',
    groups: [
      {
        title: 'What we collect',
        items: [
          'Your sign-in account: name, email and password, kept by our own sign-in server.',
          'What you and the people you invite record about your baby, including health information such as medicines and vaccines.',
          'What the service needs to work: reminder settings if you turn reminders on, the push token of the iOS or Android app while it shows a Lotties widget, and technical logs.',
          'If you start the Cry monitor: the microphone, analysed only on your device and never recorded; only the crying spells it detects are saved.',
          "If you turn on the experimental hands-free mode in a phone app: your voice, through the microphone, turned into text by the phone's own speech recognition on the phone, to log the entries you say (such as a bottle or a diaper change) and, in its guided test, to test how well the app understands spoken commands; Lotties does not record or send the audio or the text, and the entries it logs are marked as made by hands-free. It is optional, off until you turn it on, and you can turn it off at any time.",
          'If you turn on the optional rest estimate: your work and night windows and time zone; the estimate is worked out when you ask, shown only to you and never stored.',
        ],
      },
      {
        title: 'What we do not do',
        items: [
          'No advertising, no analytics or tracking tools, and no selling of data.',
          'No medical advice: Lotties is not a medical device.',
          "Your data reaches other companies only when you use a feature that needs them, such as reminders, the apps' widgets or Alexa.",
        ],
      },
      {
        title: 'Your key rights',
        items: [
          'Download your data: [Hub > Export data](/hub/export).',
          'Delete your account and your data: [Settings > Account and data](/settings#account).',
          'Ask, correct or complain: [contact us](#privacy-contact) or the ANPD.',
        ],
      },
    ],
  },
  sections: [
    {
      id: 'controller',
      title: 'Who is responsible',
      blocks: [
        {
          kind: 'p',
          text: 'Lotties was built to help parents navigate the journey of raising a baby without the burden of expensive tracking tools and subscriptions. It exists because we believe every family deserves access to the same tools we use for our own children, free from cost barriers.',
        },
        {
          kind: 'p',
          text: "This policy explains how the Lotties service at lotties.app and its iOS and Android apps handle personal data. Responsible for that data (the controller, or controlador, under Brazil's General Data Protection Law, the LGPD): {controller}.",
        },
        { kind: 'p', text: 'Contact: {contact}. Data protection contact (encarregado): {dpo}.' },
        {
          kind: 'p',
          text: 'Lotties runs on servers that the maintainer operates in a home lab, on their own hardware, not on a cloud provider: the app, its database and the sign-in server (Keycloak).',
        },
        {
          kind: 'p',
          text: "Lotties is free, open-source software (AGPL-3.0). Anyone can run their own copy from the [source code]({repoUrl}). A copy run by someone else is that operator's responsibility, with its own privacy terms; this policy covers only lotties.app.",
        },
      ],
    },
    {
      id: 'data',
      title: 'What we collect and why',
      blocks: [
        {
          kind: 'p',
          text: 'We collect only what the features you use need. The table lists each kind of information, what it includes and why we use it.',
        },
        {
          kind: 'table',
          id: 'data',
          caption: 'Information Lotties handles',
          columns: ['Information', 'What it includes', 'Why we use it'],
          rows: [
            {
              id: 'account',
              cells: [
                'Your sign-in account',
                'The details you register with at our sign-in server (Keycloak), such as your name and email address, and your password, which Keycloak keeps only in a protected form (a one-way hash). The Lotties server keeps just an internal id and your display name (optional, you can clear it) and, if you choose, a role label such as Mother, Father or Friend; it never reads your email. The app on your device receives your name and email from the sign-in server. We also keep your measurement unit choice (automatic, metric or US customary), which only changes how amounts are shown to you; records stay stored in metric units.',
                'To let you sign in on your devices, and to show your name to the people you share a baby with.',
              ],
            },
            {
              id: 'consent',
              cells: [
                'Your consent records',
                "When you accept the terms of use and this policy: your internal user id, the version you accepted, the date and time, the language you read it in and whether you declared that you are the child's parent or legal guardian or an adult they authorised. The same for each optional feature you turn on or off (reminders, the Alexa skill, AI assistants, listening for “Lotties”). No IP address and no device details.",
                'To show that you consented, to ask again after a material change, and to keep the optional choices you made. Deleted with your account.',
              ],
            },
            {
              id: 'babyProfile',
              cells: [
                "Your baby's profile",
                'A name is optional: you can give the baby only a label (Baby, Girl, Boy or a text you choose) and add a real name whenever you want. The date of birth is stored only as the week of birth (the Monday of that week); babies registered earlier keep the exact date until you edit it or choose to store only the week. If you fill them in, vaccine details: the vaccine network you use (public, or also private), weeks of pregnancy at birth, and whether the mother had the RSV vaccine in pregnancy.',
                "To show ages and the day's routine, and the vaccine schedule that fits your baby.",
              ],
            },
            {
              id: 'records',
              cells: [
                'Daily records',
                'What you and the people you invite log: sleep, feeds and bottles (amounts, the formula used), diapers, baths, tummy and outdoor time, crying spells, milestones, the notes you add to entries, your own entry types and running timers.',
                'This is what the app is for: to keep the log, sync it across devices and people, and calculate summaries and estimates for you.',
              ],
            },
            {
              id: 'health',
              cells: [
                'Health information about your baby',
                'Medicines and prescriptions you enter and the doses given, temperatures, symptoms, belly pain, spit-up, teething, weight, length and head size, vaccinations (date, clinic, batch, who gave it), appointments (time, place, doctor, notes, outcome), formulas, and the notes and suggestions of a doctor you invited.',
                "To keep your baby's health log, show the medicine and vaccine schedules from what you entered, and send the reminders you turn on. This is sensitive personal data under the LGPD.",
              ],
            },
            {
              id: 'predictionAccuracy',
              cells: [
                'Accuracy of the estimates',
                "When someone who can see a baby opens its estimates in the app (such as when the next sleep, feed or diaper may come), or when a recent entry is logged for the baby by any means (the app, a voice assistant, a widget or a shortcut), our server works out the estimates and saves, for each one: the baby's internal id, the kind of entry, the time of the entry it counted from (and, for a record worked out later from entries already logged, the time of the entry it was worked out at), the expected time with the earliest and latest time it may come, for a feed the range of bottle amount expected, how many past entries it used, the version of the method, the baby's age band (such as 0 to 3 months) and the part of the day. When the next entry of that kind is logged, or its time is corrected, the real time and the difference in minutes are added, with how far the real time fell outside the expected range of times and whether the estimate was right (inside the range), wrong or not judged; for a finished bottle, also the amount drunk, how far it fell outside the expected range and whether that was right. The record can also hold an answer to whether the estimate was right, although the app does not ask for one today. Such records can also be worked out later from entries already logged. For an estimate saved when an entry is logged, day and night are read in the time zone saved in the notification settings of the person who logged it or, without one, of the baby's other family members; if no single time zone is known, nothing is saved then. They hold no name, note or account id, are not shown in the app and are not part of the export file or the backup; you can ask us for them (see [Your rights](#privacy-rights)). They are not combined with other families' records.",
                'To check how close the estimates come to what really happened, so that the estimates shown to you stay accurate. They are worked out from the records above (daily records and, for an estimate about a medicine dose, health information).',
              ],
            },
            {
              id: 'careProviders',
              cells: [
                'Doctors and clinics you save',
                'The name, specialty, professional registration (such as a CRM number), clinic, address, phone, WhatsApp, email, website and notes of the professionals and places you add.',
                'To keep their contacts at hand and fill in appointments quickly.',
              ],
            },
            {
              id: 'doctorProfile',
              cells: [
                'Health professional profile',
                'If you declare that you are a health professional: your specialty (the only required field) and, if you choose, your name and your registration number. Families see your name and your registration only for the fields you choose to share; otherwise they see only your specialty. It is self-declared: Lotties does not verify it.',
                "So that the families who invite you as their baby's doctor know who you are.",
              ],
            },
            {
              id: 'sharing',
              cells: [
                'Sharing and roles',
                'Who belongs to each baby and with which role, the sections shared with each doctor, and invites (an invite is a link you share yourself; we store only a one-way fingerprint of it, its role and when it expires).',
                'To share a baby only with the people you choose, with the access you choose.',
              ],
            },
            {
              id: 'accessLog',
              cells: [
                'Doctor access log',
                "When a doctor you invited opens your baby's data: who, with which role and when (at most one entry per hour).",
                "So that the baby's owner can see when each doctor looked.",
              ],
            },
            {
              id: 'notifications',
              cells: [
                'Reminders',
                'If you turn on notifications on a device: the push address your browser gives us and its keys, a device label (such as "Chrome on Android"), language, time zone, quiet hours, the reminders you chose, and a delivery record (ids, kind, time and status, never the text).',
                'To send the reminders you asked for, at your local time.',
              ],
            },
            {
              id: 'widgetUpdates',
              cells: [
                'Widget updates (iOS and Android apps)',
                'Only in the iOS or Android app, while a Lotties widget is on your home screen (or, in the iOS app, on your lock screen): the push token Apple or Google gives the app on that device, which of the two it is, for Apple whether it is a development build, when it was registered and last renewed, when we last sent to it, whether sends failed, and when and why it was switched off. No device name or model.',
                "To tell the app on your other devices, and on your family's devices, that something changed in a baby's records, so that it can update its widgets. The message carries no content: the app then fetches the changes over its normal connection to us.",
              ],
            },
            {
              id: 'cryMonitor',
              cells: [
                'Cry monitor (optional, web app)',
                'Only if you start the Cry monitor on a device: the microphone of that device listens while the monitor page is open. The sound is analysed on that device, about one second at a time, and discarded at once: it is never recorded, stored or sent, not even to us. What is saved is a crying spell in the log (when it started and ended, marked as detected automatically) and, if you answer, whether the baby was really crying. The sound model and its program come from our own server; no other company takes part. On the device: that you agreed, when and to which version of the text, and the sensitivity you chose.',
                'To notice crying and log it for you, and to alert the family members who turned on that notification. Your answers keep false alarms out of patterns and statistics.',
              ],
            },
            {
              id: 'handsFree',
              cells: [
                'Hands-free mode (optional, experimental, phone apps)',
                "Only in the iOS and Android apps: hands-free is not in the web app. It is an experimental feature, off until you turn it on yourself in Settings > Experimental > Hands-free (experimental), after a screen that explains it; if you had turned on the earlier voice test, which logged nothing, or an earlier hands-free that could not pause or resume, you are asked again. It is used to log entries by speaking, to stop, pause or resume a running timer, to answer four questions (when the last feed was, how much milk the finished bottles of today held, when the last diaper change was, and the running or last sleep), and, in its guided test, to test how well the app understands spoken commands. Turning it on asks for no permission: the app asks for the microphone and, on iPhone, for speech recognition only when you tap to speak and the permission was not given yet. The microphone listens only after you tap to speak, until your phrase ends or you cancel; leaving the screen or the app stops it too. What you say is turned into text by the phone's own speech recognition, which Lotties asks to run on the phone itself (on-device mode); if the phone cannot do that for the language, the app says so and does not use a server instead. On Android, if the language is missing, a button in the technical details can ask the phone's own speech service to download it; that service fetches it from its own provider (for example Google), and Lotties sends it no audio and no text. The sound is never recorded, stored or sent by Lotties, not even to us. The recognised text stays in the app's memory, on that screen, until you leave it; what you say in Speak is never saved, sent or exported. When the app understands a command (a bottle and its amount, a breastfeed and its side, a sleep, a wake-up, a diaper change), it logs it at once for the baby on the screen as an ordinary entry, the same as a tap: saved on the phone and sent to our server with the next sync, for the people who see that baby. These entries are marked as made by hands-free; the mark holds only the word “handsfree”. It can stop a running breastfeed or sleep (with its night wakings), and pause or resume a running breastfeed, bottle, sleep or night waking, including one another person started, without changing anything else someone logged; such an entry is marked as changed by hands-free. It never deletes what someone else logged; “undo” removes only the last entry it made itself on that phone, within 60 minutes and only if nobody changed it, the same way a delete in the app does. It never logs a medicine. In the guided test, where you read fixed test phrases, nothing is logged, and the results leave the phone only if you export the results file yourself and choose where to send it. The file holds the test phrases, the text the phone recognised for each (with its alternatives, confidence and timing) and how the app understood it, the summary, the app version, and what the phone reports about its speech recognition (platform, system version, languages, permission states); never your account, any baby data or what you said in Speak. Extra phrases: from time to time Lotties may publish extra ways to say these commands (for example “fralda de caca” for a dirty diaper), one list that is the same for everyone. The phone apps that have hands-free download it from our own server with your usual sign-in, at most about once an hour while online; nothing about you, the baby or what you said is sent with that request. It is kept on the phone until a newer list replaces it or you sign out (on the iPhone, a copy also goes into the file the locked phone reads, below), and the app shows it under Voice commands, “Also understood”. An added phrase can only mean a command the app already has, never a medicine, an undo or a delete, and tap to speak uses only the ones Lotties has confirmed and the questions. The list holds no personal data; who on the Lotties team added or published each phrase is recorded on our server, and that link to the person is removed if their account is deleted. Using it is optional: not using it changes nothing else in the app. You can turn it off at any time: switch it off in Settings, or remove the microphone permission (and, on iPhone, the speech recognition permission) for Lotties in the phone's settings. Signing out turns it off too. Listening for “Lotties” (in Portuguese, “lótis”) is an experimental part of hands-free that is being prepared for the Android app and the iPhone app; it is not available to the public yet. Where an app has it, it is off until you turn it on yourself under Settings > Experimental > Hands-free, after a screen that explains it and two boxes you tick (that the app listens all the time while it is on, and that you will tell the people at home); the app records that optional consent. On Android, it asks for the microphone and notification permissions, and it downloads a speech model once from our own server (about 33 MB for Portuguese, about 41 MB for English); nothing about you or the baby is sent with that download. Started with a tap, it listens through the microphone, screen locked included, until you stop or pause it, the time you chose ends, the battery is low or you sign out, and, on Android, a notification shows the whole time. The sound is analysed inside the Lotties app on the phone to notice “Lotties” and then the command; on Android, for the command, the phone's own speech recognition may be used, in its on-device mode only. The sound is never recorded, stored or sent, and the recognised text is dropped once the command is understood, unless you choose to keep it for a guided test report (below). Anyone near the phone, and the TV, is heard and can give a command. What it understands is logged and marked as made by hands-free, as above; with “Ask before logging”, which is on unless you turn it off, every command is logged only after the phone repeats it and you say “yes”; with it off, some commands (undo, a timer someone else started, an unusual amount, a phrase that could be a question, a phrase Lotties added recently) are still logged only after you say “yes”, and the phone answers with a short sentence. Unlike tap to speak, it can log that the medicine was given (“gave the medicine”), only when exactly one medicine your family registered is active with a fixed dose and always only after you say “yes”, copying the registered medicine, prescription and dose as the app's “Give now” button does, without computing, checking or suggesting anything; and it can read your own medicine reminders (how many are due and the next time). It never says a medicine's name, an amount or a unit. If you choose tones only, the phone says no sentence, so with “Ask before logging” on nothing is logged. On the phone it keeps your choices for it, the speech models, and how the last listening ended (a time and a reason, never any sound): turning it off deletes the models and that record, and signing out deletes all of it. In the Android app, to test it, there is a guided test, where you read fixed prompts aloud, and a listen-only mode; in both, nothing is logged and nothing is said. In listen-only mode the app can keep counters on the phone: how long it listened, how often and when it woke and with which spelling of the word, what it would have done, pauses, stops and errors, the battery level and the app's processor time; never any sound or words. They stay until you reset them, turn it off or sign out. The guided test's results stay in the app's memory until you clear them, close the app or sign out. Both leave the phone only in a report you look at first and then share or copy yourself, to wherever you choose: it holds the app version, the phone model and Android version, the test prompts and results and the counters, never your account or any baby data. What the phone understood during the test's steps is in it only if you turn on a switch for that, and anyone speaking nearby may be in that text. On the iPhone, it asks only for the microphone, with no notification: iOS shows its microphone indicator while it listens. If you choose tones only, what the phone did not say (its answer, or that nothing was logged) is shown instead as one quiet notification made on the iPhone itself, which replaces the previous one and is sent nowhere; it shows only if Lotties may post notifications (the first time, iOS asks you; you can say no or turn them off later in the phone's settings), your iPhone's settings decide whether its text shows on the lock screen, and it is removed when you sign out, switch account or turn the mode off. The speech models come inside the app, so nothing is downloaded, and the phone's own speech recognition is not used. After a question the phone beeps, and your “yes” is heard only after the beep; for now it uses the phone's own speaker and microphone, not AirPods or other Bluetooth headphones. A call, Siri or an alarm pauses it, and listening may come back only when you open Lotties. So that a command can be understood and answered with the screen locked, the app keeps two files on the iPhone, in its own storage and out of the phone's backups: a copy of what the commands need from the selected baby's recent entries (the running timers, the last feeds, sleeps and diaper changes, today's bottles, the current formula, which registered medicines are active, as internal codes without a name or a dose, and the number of medicine reminders due with the next reminder time; never a note) together with the extra phrases list described above, and the understood commands that wait until Lotties is open on the screen. A waiting command holds what was understood (its kind and values, such as a 120 ml bottle) and when it was said, never the words or the sound. When Lotties is open, each one is checked against the log and logged like any other entry, sent to our server with the next sync; nothing else is sent to any server. A command that can no longer be logged as the phone said (for example, someone already ended that sleep) is not logged: it shows in the list “Voice commands not logged” on that iPhone, with its kind, values, time and reason, until you remove it. Turning it off or signing out deletes the two files and the list; if your session expires, they stay on the iPhone until you sign in again with the same account (signing in with another account deletes them). The guided test and the listen-only mode are not on the iPhone. Checking entries: in a phone app, for an entry that hands-free made, you can say in the app whether it was logged right (Right, Wrong, or what it should have been), and a button “I spoke and nothing happened” notes that a wake attempt logged nothing. The app keeps these answers on that phone only, per account, in a list of at most 500 rows that holds the kind of entry, whether it came from listening for “Lotties” or from tap and speak, whether a “yes” was asked and answered, your answer and when, and the platform and the language; for “nothing happened”, those and the time. It never holds what was said or heard, the amount or time the entry recorded (only when it was spoken or checked), a note, a baby or a person, or any sound. The list is not synced, not in the Lotties backup file or export, and not sent anywhere. It leaves the phone only if you tap “Share results” and choose, in the phone's share sheet, where to send the text report, or tap “Copy results” to copy it; the report holds counts, rates, the app version, the platform, the language and the rows, and no account, baby or text. The report file the app writes in its own cache for sharing is removed when you tap “Clear results”, share again, sign out, switch account or delete your account. Using it is optional: not using it changes nothing else in the app.",
                'To log entries by speaking, stop, pause or resume running timers and answer four questions about your log, as an experimental feature, and to let you test how well the app understands spoken commands. The audio and the recognised text are never sent to our servers; the entries it logs are saved and synced like the ones you tap.',
              ],
            },
            {
              id: 'assistants',
              cells: [
                'Voice assistant (Alexa)',
                'The baby you choose for voice commands (Settings > Voice assistants) and, if you enable and link the Lotties Alexa skill, in each request from Amazon the command and its values (such as "bottle" and "120 ml", a temperature reading, a belly pain level from 1 to 5, a symptom or milestone chosen from a fixed list, or the name of a medicine you registered when you say you gave a dose), the language and a sign-in token for your account.',
                'To log entries, to answer questions and to read back the medicine reminders you registered, by voice.',
              ],
            },
            {
              id: 'rest',
              cells: [
                'Rest estimate (optional, off by default)',
                'Only if you turn on the rest estimate for yourself in Insights (the Rest tab): your work windows, your night window, your time zone and two numbers of minutes you can change, and, if you choose to answer "Are you up for the day?", the time you said you got up that night. When you open the estimate, our server reads the log of the baby (the sleep entries and the other entries of the night) and works out a rough range of when you may have rested. The estimate is shown only to you, is not stored anywhere, and is not shown to other members, the owner, a doctor, voice assistants, exports or backups. It is a guess made from the baby\'s log, not a measurement of your body, and no other company takes part.',
                'To show you, and only you, a rough estimate of how a night with the baby may have gone for you.',
              ],
            },
            {
              id: 'technical',
              cells: [
                'Technical logs',
                'What our servers record to run the service: internal ids of the account and baby involved, the kind of action and its result, and errors. The web server also records the network address (IP) a page request came from, the page and the browser type. The text of an address search can appear in the log of that request.',
                'To keep the service working, investigate problems and protect it from abuse.',
              ],
            },
            {
              id: 'device',
              cells: [
                'On your device',
                "A copy of your babies' records for offline use, the changes waiting to be sent, your sign-in session and your preferences.",
                'So that the app works without a connection and opens quickly. See [Cookies and storage on your device](#privacy-device-storage).',
              ],
            },
            {
              id: 'backups',
              cells: [
                'Copies and exports',
                'Copies of the database that the maintainer makes before updates that change it, and the files you export from the app.',
                'To recover the service if an update fails, and to let you keep or move your data.',
              ],
            },
          ],
        },
        {
          kind: 'note',
          text: "Lotties does not ask for your location, contacts, camera or photos. In the web app, it asks for the microphone only when you start the Cry monitor on a device, and uses it only while that page is open; the sound never leaves the device. In the iOS and Android apps, the microphone (and, on iPhone, speech recognition) is optional and asked for only if you turn on the experimental hands-free mode in Settings and then tap to speak, or, in an app that has it, turn on listening for “Lotties” (on Android it then also asks for notifications); you can turn it off at any time in Settings or in the phone's settings. The app contains no advertising, analytics or crash-reporting tools.",
        },
      ],
    },
    {
      id: 'other-people',
      title: 'Information about other people',
      blocks: [
        {
          kind: 'p',
          text: "Some of what you enter is about other people: a doctor's or clinic's contact details, the doctor of an appointment, the mother's RSV vaccination, names in notes. Enter only what you need and have the right to share, and keep it accurate. You are responsible for that information.",
        },
        {
          kind: 'p',
          text: "The Doctors and clinics list is for contact details; health information belongs in your baby's own records.",
        },
        {
          kind: 'p',
          text: "The Cry monitor's microphone also hears anyone else in the room, such as a nanny or visitors. Nothing is recorded or kept, but tell them when it is on.",
        },
      ],
    },
    {
      id: 'legal-bases',
      title: 'Why we may use it (legal bases)',
      blocks: [
        {
          kind: 'p',
          text: 'The LGPD allows personal data to be processed only on a legal basis. These are ours:',
        },
        {
          kind: 'list',
          items: [
            'Your account, your records and sharing with the people you invite: to provide the service you asked for (LGPD art. 7, V).',
            "Health information about your baby (sensitive data): your consent for this purpose (art. 11, I). You give it when you choose to record that information in the app, to keep your child's log. You can withdraw it at any time by deleting those records or your account.",
            'Sharing with a doctor you invite: your specific consent, given when you create the doctor invite and choose the sections the doctor sees (art. 11, I). You can change the sections or end the access at any time.',
            'Widget updates: to provide what you asked for when you add a Lotties widget in the iOS or Android app, a widget that stays current (art. 7, V). The message carries no content, and signing out, or removing the widgets and opening the app, stops it.',
            'Optional features you turn on (reminders, the Alexa skill, the address search): your consent (art. 7, I, and art. 11, I when a reminder is about a medicine or a vaccine). You withdraw it by turning the feature off or unlinking the skill.',
            'The rest estimate: your consent, given when you turn it on for yourself in Insights, as it can reveal when you work and rest (art. 7, I, and art. 11, I as it may be read as health information). Nobody can turn it on for you. You withdraw it by turning it off, and you can delete its settings and answers there.',
            "The Cry monitor: your specific consent, asked on each device before it starts, from a member who may log for the baby (art. 11, I, and art. 14, §1). You withdraw it on the monitor's page; the spells already logged stay as ordinary records until you delete them.",
            'The accuracy of the estimates: worked out from your records to provide the estimates you see (art. 7, V) and, when an estimate is about a health entry such as a medicine dose, under your consent for health information (art. 11, I).',
            'Technical logs and protecting the service: our legitimate interest in keeping it running and safe (art. 7, IX), limited to what that needs and never using health information.',
            'When the law or an authority requires us to keep or hand over data: compliance with a legal obligation (art. 7, II, and art. 11, II, a).',
          ],
        },
        {
          kind: 'p',
          text: "Data about a child is always processed in the child's best interest (art. 14); see [Children](#privacy-children).",
        },
      ],
    },
    {
      id: 'consent',
      title: 'Your consent and the terms of use',
      blocks: [
        {
          kind: 'p',
          text: "Before you use Lotties we ask you to accept the [Terms of use](/terms) and this policy, once for each version, and to declare that you are the child's parent or legal guardian, or an adult they authorised (a family member, caregiver or health professional). It is your specific and highlighted consent to process a child's health data to run the service (LGPD art. 11, I, and art. 14, §1). Each person consents for herself, the family's owner, an invited parent or caregiver and a doctor alike.",
        },
        {
          kind: 'list',
          items: [
            'What we record: your user id, the version, the date and time, the language of the text and the capacity you declared. Not your IP address. The records are deleted with your account.',
            "Until you accept, the server refuses every request for a baby's data, and reminders, the Alexa skill and AI assistants do not work for you. You can always open your account settings, download your data and delete your account.",
            'Optional features (reminders, the Alexa skill, AI assistants) have their own consent, off by default, recorded when you turn them on or off, with a sentence next to the switch saying what leaves our control.',
            'A material change (new data collected, a new recipient or purpose, a change in your rights or in who is responsible) asks for your consent again before you continue. A minor change shows a notice with a link to this page.',
            'You can withdraw your consent at any time. Because Lotties cannot work without it, withdrawing means downloading your data and deleting your account in Settings > Privacy and data. If you decline at the start, you are signed out and nothing about a child is stored.',
            'Lotties is a beta: it can have bugs, go offline and lose data, and no system is fully secure, so a leak cannot be ruled out. We take the security measures described below and, if something relevant happens, we will tell you and the ANPD as the law requires.',
          ],
        },
      ],
    },
    {
      id: 'sharing',
      title: 'Who sees your data and who we share it with',
      blocks: [],
      subsections: [
        {
          id: 'people',
          title: 'People you share a baby with',
          blocks: [
            {
              kind: 'p',
              text: "A baby's records are seen only by the people its owner invites, with the role they get:",
            },
            {
              kind: 'list',
              items: [
                'Owner and Parent: see everything, and record and change entries. Only the Owner manages members, invites and doctor access.',
                "Caregiver: sees the baby's records and logs entries; changes only the entries they logged.",
                'Viewer: only reads.',
                "Doctor: sees only the sections the owner shares (daily log, growth, medicines, vaccines, formulas, notes), never appointments, members or your saved doctors and clinics. The owner can see in the access log when each doctor opened the baby's data, and can change or end that access at any time.",
              ],
            },
            {
              kind: 'p',
              text: 'Notes marked private are seen only by their author. Doctors in Lotties declare themselves; we do not check their registration.',
            },
          ],
        },
        {
          id: 'companies',
          title: 'Companies and services that receive data',
          blocks: [
            {
              kind: 'p',
              text: 'We do not sell personal data and do not give it to advertisers, data brokers or analytics companies. Data reaches other companies only in these cases:',
            },
            {
              kind: 'table',
              id: 'recipients',
              caption: 'Who receives data from Lotties, and when',
              columns: ['Who', 'What they receive', 'When'],
              rows: [
                {
                  id: 'cloudflare',
                  cells: [
                    'Cloudflare (DNS and reverse proxy)',
                    "All traffic to lotties.app and auth.lotties.app passes through Cloudflare's network before reaching our servers. Cloudflare sees your network address, the pages and API routes you request, and the encrypted content of those requests. It does not receive your account credentials or baby records in a form it can read beyond what HTTPS allows a proxy to see.",
                    'Always, whenever you use lotties.app.',
                  ],
                },
                {
                  id: 'pushServices',
                  cells: [
                    'Browser push services: Google (Chrome and most Android browsers), Mozilla (Firefox), Apple (Safari) and Microsoft (Edge)',
                    'Your device\'s push address, and the time and size of each reminder or alert (such as the Cry monitor\'s "Crying detected"). The content is encrypted so that only your device can read it; your device writes the text you see. No sound is ever sent.',
                    'Only if you turn on notifications on a device.',
                  ],
                },
                {
                  id: 'appPushServices',
                  cells: [
                    'App push services: Apple Push Notification service (iOS app) and Google Firebase Cloud Messaging (Android app)',
                    "The app's push token on your device and, when something changes in the records of a baby you follow, a message with no content: no name, no entry, no time of an entry, nothing about the baby. From the messages Apple and Google learn only that this app was told to update, and when. In the Android app, to make the token, the Firebase library inside the app also sends Google, per Firebase's documentation, a Firebase installation id, the app's package and Firebase app id, and the versions of the app, of Android and of the library. The iOS app adds no library for this: it asks iOS for the token.",
                    'Only in the iOS or Android app, while a Lotties widget is on your home screen (or, in the iOS app, on your lock screen).',
                  ],
                },
                {
                  id: 'alexa',
                  cells: [
                    'Amazon (Alexa)',
                    "Amazon records and processes what you say to Alexa, under Amazon's own privacy terms. Lotties receives only the command and its values, and sends back a short answer that Alexa speaks. The answer does not include your baby's name unless you turn on “Say my baby's name in answers” in Settings, Voice assistants, and it does not include the name of a medicine unless you turn on “Say the names of my medicines in answers” there. It never includes text that you or other people typed (notes, appointment titles, formula names) or any data about a doctor or a clinic (name, address, phone, e-mail, registration): of the doctor it can say only the specialty of the next appointment, such as “with a pediatrician”, when what you typed matches a known specialty. It never includes the amount, dose, schedule or interval of a medicine. It can include feed and sleep times, diaper counts, the date and time of the next appointment (and, for a built-in kind such as a vaccination, that kind), the vaccines that are due, what you just logged (such as a bath, a temperature reading, a symptom or that a medicine dose was given, as you said it, with no judgement and no advice), the number of medicine reminders you registered that are due and the time of the next one (with the statement that they are your own reminders and not recommendations from Lotties), and estimates and summaries worked out from your log: the expected next nap, feed or diaper change, the diapers a day on average, the amounts of the last bottles, the sleep so far today, and, if you ask why the baby is crying, the likeliest everyday causes with the logged facts behind them. Entries made by voice are marked in the app as made through Alexa; the mark holds only the word “alexa” and, for a deletion request, the time. Amazon also keeps the sign-in token that links the skill to your account.",
                    'Only if you enable the Lotties skill and link your account. Unlink it in the Alexa app to stop.',
                  ],
                },
                {
                  id: 'addressLookup',
                  cells: [
                    "Address search: BrasilAPI, ViaCEP and OpenStreetMap's Nominatim",
                    'Only the postal code (CEP) or the text you typed, sent by our server. Not your network address, your account, your baby or anything else.',
                    'Only when you press Find address while adding a doctor or clinic.',
                  ],
                },
                {
                  id: 'userLinks',
                  cells: [
                    'Apps and sites you open from Lotties: Google Maps, WhatsApp, and your phone, email and calendar apps',
                    'What you choose to send: the address you open in a map, the number you call or message, an appointment you add to your calendar, an invite link or a file you share.',
                    'Only when you tap such a link or share something yourself. Their own terms apply.',
                  ],
                },
                {
                  id: 'appStores',
                  cells: [
                    'Apple App Store and Google Play',
                    'They handle the download of the app. Depending on your device settings, they may share aggregate statistics and crash reports with us; never your records.',
                    'Only if you install the iOS or Android app.',
                  ],
                },
                {
                  id: 'github',
                  cells: [
                    'GitHub',
                    "Nothing is sent automatically. If you tap Report a problem, GitHub's issue form opens with four technical facts already filled in: the app version, your platform (web, iOS or Android), the app's language and the screen you were on, with any ids removed. Never your name, account, baby or records. GitHub receives these four facts when the form opens; nothing is posted unless you choose to submit it. If you visit our source code or write to us there, GitHub's terms apply, and issues are public.",
                    'Only if you visit, write, or tap Report a problem.',
                  ],
                },
              ],
            },
            {
              kind: 'p',
              text: 'We may also disclose data when the law or a court order requires it.',
            },
          ],
        },
      ],
    },
    {
      id: 'children',
      title: 'Children',
      blocks: [
        {
          kind: 'p',
          text: 'Lotties is made for adults: parents, other caregivers and health professionals. It is not meant to be used by children.',
        },
        {
          kind: 'p',
          text: "The app holds information about babies, recorded by their parents or legal guardians and by the people they invite. Under the LGPD (art. 14) we process it in the child's best interest and only to run the app for the family: never for advertising, and never to make decisions about the child or the family.",
        },
        {
          kind: 'p',
          text: "Add a baby only if you are the baby's parent or legal guardian, or have their permission. A parent or legal guardian can ask us to see, correct or delete the child's data (see [Your rights](#privacy-rights)).",
        },
        {
          kind: 'p',
          text: "The Cry monitor listens in the baby's room only on a device where a family member who may log for the baby started it and agreed to its terms. The sound is analysed on that device and never kept; only the crying spells are logged.",
        },
      ],
    },
    {
      id: 'rights',
      title: 'Your rights and how to use them',
      blocks: [
        {
          kind: 'p',
          text: "Under the LGPD (art. 18) you can ask us to: confirm that we process your data and give you access to it; correct incomplete, wrong or outdated data; anonymize, block or delete data that is unnecessary, excessive or processed against the law; give you your data to take to another service; delete data processed with your consent; tell you whom we shared it with; tell you that you may refuse consent and what follows if you do; and withdraw your consent. You can also complain to Brazil's data protection authority, the [ANPD](https://www.gov.br/anpd/pt-br).",
        },
      ],
      subsections: [
        {
          id: 'in-app',
          title: 'In the app',
          blocks: [
            {
              kind: 'list',
              items: [
                'See and correct: what you record is shown in the app, and you can edit it as your role allows. Your health professional profile is in Settings.',
                'Download a copy: [Hub > Export data](/hub/export) downloads a complete, readable file of one baby (Owners and Parents), which another Lotties server can import. In [Settings > Account and data](/settings#account), Download my data saves what this device holds. A health professional finds it in the doctor area, [Settings > Account and data](/doctor/settings#account): her professional profile and the notes, suggestions and measurements she recorded.',
                'Delete entries: a deleted entry disappears at once on every device. The server keeps it hidden, so that every device learns of the deletion, until the baby or your account is deleted; ask us if you need it erased sooner.',
                'Stop sharing: the owner removes members and doctors in [Hub > Members and roles](/hub/family), where anyone can also leave a baby.',
                "Withdraw consent for optional features: turn notifications off in [Settings](/settings#notifications), unlink the skill in the Alexa app, change or end a doctor's access in [Hub > Doctor access](/hub/family#doctor-access), turn the rest estimate off or delete its data in the Rest tab of [Insights](/insights), and withdraw the Cry monitor's consent on its page, [Hub > Cry monitor](/hub/cry-monitor), on each device. Widget updates stop on a device when you sign out there, or once you remove its last Lotties widget and open the app (it checks each time it opens).",
                'Delete your account: [Settings > Account and data](/settings#account) > Delete my account (in the doctor area, [Settings > Account and data](/doctor/settings#account)). Babies only you use are erased with all their records. On a baby other people keep, your access ends; your private notes, reminders and doctor profile are deleted; and what you added stays for them under the name "Former member". If you are the only owner of a baby others use, make someone else an owner first.',
                'Your sign-in account at our sign-in server is deleted together with your data when our server is set up to do it, and the app says before you confirm whether it will be. When it is not set up, or the sign-in server cannot be reached at that moment, your data is still erased, the app tells you that the sign-in account remains (it holds no baby data), and you can ask us to remove it.',
              ],
            },
          ],
        },
        {
          id: 'ask-us',
          title: 'By contacting us',
          blocks: [
            {
              kind: 'p',
              text: "For anything else, or if you cannot sign in: {contact}. We may ask you to confirm that it is you, for example by writing from your account's email address. We answer as soon as we can, and send a complete statement of your data within 15 days, as the LGPD sets (art. 19).",
            },
          ],
        },
      ],
    },
    {
      id: 'retention',
      title: 'How long we keep data',
      blocks: [
        {
          kind: 'list',
          items: [
            'Your records: until you delete them, the baby is erased or you delete your account.',
            'Deleted entries: kept hidden until the baby or your account is deleted (see [Your rights](#privacy-rights)).',
            "Accuracy of the estimates: each record is deleted once the time its estimate counted from is more than 180 days in the past, but only the next time our server saves a new accuracy record for that baby (which happens when someone opens the baby's estimates, usually after a new entry). There is no automatic clean-up in between: if no new record is saved for the baby, they stay until the baby is erased. Deleting an entry does not delete these records.",
            'What you added to a baby other people keep: stays with that baby after you leave or delete your account, without your name.',
            'Your sign-in account: until you delete your account.',
            'Your measurement unit choice: until you change it or delete your account.',
            'Your rest estimate settings and the "I am up" times you answered: until you change them, turn the estimate off and delete them there, or delete your account. The estimate itself is never kept.',
            'Reminders: the delivery record for 14 days; snooze and dismiss choices for 7 days after the last change. A device that does not open the app for 90 days stops getting reminders, and the push address of a device that was switched off is deleted 30 days later.',
            'Widget updates: the push token of a device is switched off when you sign out there, when the app finds its last Lotties widget removed (it checks each time it opens), when Apple or Google says it no longer works or sends to it keep failing, or when the app has not renewed it for 60 days; switched-off tokens are deleted 30 days later.',
            'Doctor access log and invites: kept with the baby until it is erased.',
            'Cry monitor: the sound is never kept. The crying spells it logs are ordinary records (above); its consent stays on the device until you withdraw it or sign out.',
            'Hands-free mode: the sound is never kept. The recognised text stays on the screen until you leave it, and leaves the phone only in a guided-test results file you export yourself. The entries it logs are kept like any other entry. The choice to turn it on is kept on the device until you turn it off or sign out. Listening for “Lotties”: nothing heard is kept; its speech models and the record of how listening last ended stay on the phone until you turn it off or sign out. On the iPhone, the copy of the recent entries and the understood commands that wait to be logged stay on the phone until they are logged, you turn it off or you sign out, and the list “Voice commands not logged” until you remove a row, turn it off or sign out. Its listen-only counters (no sound, no words) stay on the phone until you reset them, turn it off or sign out; the results of the guided test stay only in the memory of the app. Your answers about voice entries (Right, Wrong) stay on the phone until you sign out, switch to another account or tap “Clear results”, not when you turn hands-free off (you can still share or clear them afterwards); deleting your account removes them with the other data of the app on that phone.',
            'Technical logs: only as long as needed to run and protect the service.',
            'Database copies made before updates: deleted when no longer needed. Until then they still contain data deleted in the meantime.',
            'On your device: until you sign out (the app then deletes its copy) or clear the app data.',
            'Files you export: wherever you keep them. We cannot delete them for you.',
          ],
        },
      ],
    },
    {
      id: 'security',
      title: 'How we protect your data',
      blocks: [
        {
          kind: 'list',
          items: [
            'Every connection to lotties.app is encrypted (HTTPS); plain HTTP is redirected.',
            'Sign-in happens on our own sign-in server (Keycloak); the app never sees your password. Access uses tokens that expire, which the server checks on every request.',
            'On every request the server checks your role on that baby and, for a doctor, the sections shared. Private notes are filtered out in the database itself for everyone but their author.',
            'Invite links and the codes inside reminders are stored only as one-way fingerprints (hashes).',
            "The app runs only its own code: no third-party scripts, fonts or trackers, enforced by a strict Content Security Policy. The Cry monitor's sound model also comes from our own server.",
            "In the web app, only Lotties' own pages may use the microphone (a Permissions Policy), and only after you start the Cry monitor; your browser shows when it is in use. In the iOS and Android apps, the microphone is used only with the phone's own permission, which you can remove at any time in the phone's settings.",
            "Limits on the number and size of requests; the Alexa connection checks Amazon's signature on every request.",
            "The server uses a database account with limited rights and keeps passwords and keys out of the source code. The app's own logs leave out what you write.",
            'Administrator access to the servers is limited to the maintainer. We look at stored data only when needed to run the service, solve a problem you reported or comply with the law.',
          ],
        },
        {
          kind: 'p',
          text: 'No system is completely secure. Data on your device and the files you export are not encrypted by the app, so protect your device, sign out on shared devices and keep exported files safe. If a security incident may bring you relevant risk or harm, we will tell you and the ANPD (LGPD art. 48).',
        },
        {
          kind: 'p',
          text: 'Lotties runs on servers in a home lab, not in a commercial data center. The server is protected by a UPS against power loss and has automated encrypted offsite backups, but we cannot guarantee that data will never be lost. For your most important records, keep your own copy using [Hub > Export data](/hub/export).',
        },
      ],
    },
    {
      id: 'transfers',
      title: 'International transfers',
      blocks: [
        {
          kind: 'p',
          text: 'Our servers are run by the maintainer in a home lab (see [Who is responsible](#privacy-controller)). Personal data goes to other countries only through optional features you choose:',
        },
        {
          kind: 'list',
          items: [
            "Cloudflare: DNS and reverse proxy for lotties.app and auth.lotties.app. All traffic passes through Cloudflare's network, which operates worldwide, including in the United States. Cloudflare sees your network address and the routes you request; the content is encrypted between your browser and our servers.",
            'Notifications: the push services of Google, Mozilla, Apple and Microsoft, which operate worldwide, including in the United States. They cannot read the content of reminders or alerts.',
            'Widget updates in the iOS and Android apps: Apple, which runs the Apple Push Notification service, and Google, which runs Firebase Cloud Messaging, both worldwide, including in the United States. The messages carry no content.',
            'Alexa: Amazon, which processes voice requests in its own data centers, including in the United States.',
            "Address search: OpenStreetMap's Nominatim is run by the OpenStreetMap Foundation, based in the United Kingdom. BrasilAPI and ViaCEP may also use servers outside Brazil.",
            'The Apple and Google app stores and GitHub, when you use them, under their own terms.',
          ],
        },
        {
          kind: 'p',
          text: 'These transfers happen only to do what you asked for, when you turn the feature on (LGPD art. 33, IX). If you do not want them, do not turn those features on; the rest of the app works without them.',
        },
      ],
    },
    {
      id: 'device-storage',
      title: 'Cookies and storage on your device',
      blocks: [
        {
          kind: 'p',
          text: 'Lotties uses no advertising or tracking cookies, and the app itself sets no cookies. To work, also offline, it stores on your device:',
        },
        {
          kind: 'list',
          items: [
            "Your sign-in session (tokens from our sign-in server, with your name and email), in the browser's local storage. The sign-in server sets its own session cookies on its own address to keep you signed in.",
            "A copy of your babies' records and of the changes not yet sent, in the browser's database (one per account).",
            'Preferences and shortcuts: language, theme, the selected baby, pinned buttons, dismissed cards, recent values and estimates, and how often you open each place in the Hub (to order your shortcuts).',
            'An invite link you opened, until you finish signing in or creating your account, for at most a day (local storage); it is deleted once used and when you sign out.',
            'If you use the Cry monitor: that you agreed on this device (when, and to which version of the text) and the sensitivity you chose. Never any sound.',
            'If you turn on the hands-free mode in a phone app: that it is on, and which entry it logged last, or that its last action was a stop, a pause or a resume, and when (so that Undo still works after the app was closed), until you turn it off or sign out. Never any sound or recognised text.',
            'If you turn on listening for “Lotties” in an Android app that has it: your choices for it (language, time limit, night tones, listen only), the speech models it downloaded, the time and reason of how listening last ended, and the counters of its listen-only test (times, counts, codes, battery and processor readings), until you turn it off or sign out (the counters also until you reset them). Never any sound or recognised text.',
            "If you turn on listening for “Lotties” in an iPhone app that has it: your choices for it (language, time limit, night tones, “Ask before logging”), the time and reason of how listening last ended, a copy of what the commands need from the selected baby's recent entries, the understood commands (kind, values and time, never the words) that wait until Lotties is open, and the list “Voice commands not logged”, until you turn it off or sign out (after an expired session, until you sign in again). Never any sound or recognised text.",
            'In a phone app with hands-free: the list of extra voice phrases Lotties publishes for everyone (no personal data), until a newer list replaces it or you sign out.',
            'If you answer whether a voice entry was logged right, or tap “I spoke and nothing happened”, in a phone app: a list of at most 500 rows (kind of entry, whether it came from listening for “Lotties” or from tap and speak, whether a “yes” was asked, your answer and when, platform and language; for “nothing happened”, also the time), until you sign out, switch account or tap “Clear results”. Never any sound, recognised text, the amount or time an entry recorded, note or baby.',
            "The app's own files, so that it opens offline. No records are kept in that cache.",
          ],
        },
        {
          kind: 'p',
          text: "Signing out deletes this account's records and preferences from the device; the app warns you first if some changes were not sent yet. Language, theme and the Cry monitor's sensitivity stay. The iOS and Android apps keep the same data in the app's own storage; uninstalling removes it.",
        },
      ],
    },
    {
      id: 'not-medical',
      title: 'Lotties is not a medical device',
      blocks: [
        {
          kind: 'p',
          text: 'Lotties is a log and reminder tool for families. It is not a medical device and does not diagnose, treat or give medical advice. Estimates, patterns and typical ranges are information, not recommendations.',
        },
        {
          kind: 'p',
          text: "Medicine doses and schedules come only from what you or a doctor entered; always follow your doctor's guidance. Reminders can be late or missing (no connection, phone settings), so do not rely on them alone. In an emergency, contact a doctor or emergency services.",
        },
        {
          kind: 'p',
          text: 'The Cry monitor is not a baby monitor and not a safety device. It can miss crying and it can react to other sounds; it works only while its page is open and the screen is on. Always keep a way to hear your baby yourself.',
        },
      ],
    },
    {
      // A planned feature, not built (dataFlows.ts PLANNED_FLOWS, docs/design/34-community-insights.md):
      // keep the "not active yet" wording until the feature exists; the tests check it.
      id: 'community-insights',
      title: 'Community insights (optional, not active yet)',
      blocks: [
        {
          kind: 'note',
          text: "Not active yet. This feature does not exist in Lotties today: it is off for everyone, and nothing about your baby is used for it or shared with anyone. This section explains how it would work, so that you know before it exists. It would start for a baby only after the baby's Owner or a Parent turns it on.",
        },
        {
          kind: 'p',
          text: "Community insights would combine information from many babies whose families chose to take part, to give every family better estimates for their baby's age than general published tables can. It would be optional: the app works the same without it.",
        },
      ],
      subsections: [
        {
          id: 'purposes',
          title: 'What it would be for',
          blocks: [
            { kind: 'p', text: 'Group statistics, by age in weeks, for:' },
            {
              kind: 'list',
              items: [
                'How much milk to offer: typical bottle amounts per feed for babies the same age, to suggest better starting amounts.',
                "Growth: how your baby's weight, length and head size compare with those of babies the same age, next to the official growth curves.",
                'Tummy time: how much tummy time babies the same age usually get in a day.',
                "Sleep and feeding routines: typical naps, night sleep, feeds and diapers at this age, as context for your baby's own patterns.",
                "Unusual patterns: noticing when your baby's routine changes a lot from her own usual, measured against how much the routines of babies this age usually vary. It would never call a baby or a value normal or abnormal.",
                'Crying: what the families of babies the same age most often found helped, to order the suggestions of "Why is she crying?".',
                'Other estimates of the same kind, each added to the published list (see the safeguards below) before it is used.',
              ],
            },
            {
              kind: 'p',
              text: 'Like everything in Lotties, these would be information, not medical advice (see [Lotties is not a medical device](#privacy-not-medical)).',
            },
          ],
        },
        {
          id: 'consent',
          title: 'Only if you say yes',
          blocks: [
            {
              kind: 'list',
              items: [
                'It would stay off for every baby until someone turns it on, on a screen of its own that explains it in plain words. It would never be part of creating an account, accepting this policy or any other step, and the app would work the same if you say no.',
                "The choice would be made for each baby, by the baby's Owner or a Parent who confirms being the child's parent or legal guardian. Caregivers, Viewers and doctors could not turn it on. Every Owner and Parent of the baby would see whether it is on, and any of them could turn it off.",
                'We would keep a record of the choice: who said yes, for which baby, when and to which version of the text, to be able to show that the consent was given.',
                "Legal basis: the specific consent of a parent or legal guardian for this purpose, separate from any other (LGPD art. 11, I, and art. 14, §1), always in the child's best interest.",
              ],
            },
          ],
        },
        {
          id: 'data',
          title: 'What it would use, and what it would never use',
          blocks: [
            {
              kind: 'table',
              id: 'planned',
              caption: 'Planned, not collected today: what each estimate would use',
              columns: ['Estimate', 'What it would use', 'What you would see'],
              rows: [
                {
                  id: 'milk',
                  cells: [
                    'How much milk to offer',
                    'Age in weeks; the amount drunk in each bottle and whether it was formula or breast milk (never which formula); bottles per day.',
                    'Typical amounts per feed for the age, as starting shortcuts for the bottle amount.',
                  ],
                },
                {
                  id: 'growth',
                  cells: [
                    'Growth',
                    'Age in weeks at each measurement; weight, length and head size.',
                    "Where your baby's measurements sit among those of babies the same age, next to the official curves.",
                  ],
                },
                {
                  id: 'tummyTime',
                  cells: [
                    'Tummy time',
                    'Age in weeks; minutes of tummy time per day.',
                    'How much tummy time babies this age usually get.',
                  ],
                },
                {
                  id: 'routine',
                  cells: [
                    'Sleep and feeding routines',
                    'Age in weeks; per day, the number and length of naps and of night sleep, and the number of feeds and of diapers.',
                    'Typical routines at this age.',
                  ],
                },
                {
                  id: 'patterns',
                  cells: [
                    'Unusual patterns',
                    "The same daily counts and lengths, compared with the baby's own previous weeks.",
                    'A gentle note when the routine changes a lot from her own usual; never a label.',
                  ],
                },
                {
                  id: 'crying',
                  cells: [
                    'Crying',
                    'Age in weeks; how long each crying spell lasted and in which part of the day (morning, afternoon, evening or night); what the app suggested first and what you said helped.',
                    'What most often helped babies this age.',
                  ],
                },
              ],
            },
            {
              kind: 'p',
              text: "It would never use names (your baby's, yours or anyone else's), the date of birth (only the age in weeks), exact dates and times (only the part of the day), notes or any other text you write, photos (Lotties collects none), locations or addresses, your saved doctors and clinics, medicines, vaccines, symptoms or temperatures, or anything about a baby whose family did not turn it on.",
            },
          ],
        },
        {
          id: 'safeguards',
          title: 'The safeguards it would have',
          blocks: [
            {
              kind: 'list',
              items: [
                "Group numbers only: medians and ranges for each age band. No individual record will leave your family's account, and no copy of your records will be made for it.",
                'A minimum group size: a statistic will be published only when it comes from at least 20 babies of different families. Smaller groups are left out, and the app keeps using the published tables for them.',
                'A limit on the weight of each family: a family that logs a lot will count no more than any other, and extreme values will be capped, so that no single baby moves a number.',
                'Fixed statistics, not searches: the results will be a fixed set of numbers, recalculated regularly, and not answers to questions anyone can ask, so that they cannot be combined to single out one baby. Where it helps, a small amount of random noise will be added (a method called differential privacy).',
                'Calculated on our own servers (see [Who is responsible](#privacy-controller)). No other company will receive the data or the results.',
                'No selling, no advertising, no profiling of families and no decisions about your child or your family.',
                'Open: the code that calculates the statistics will be part of the open-source code, and the list of statistics, with what each one uses, will be published before it is used.',
              ],
            },
            {
              kind: 'p',
              text: 'Group statistics like these are very hard to trace back to one baby, but no method makes that impossible in every case. That is why these safeguards exist and why small groups are left out. Before the feature is switched on, the safeguards will be assessed in a data protection impact report (relatório de impacto à proteção de dados pessoais, under the LGPD).',
            },
          ],
        },
        {
          id: 'results',
          title: 'Who would see the results',
          blocks: [
            {
              kind: 'list',
              items: [
                'People using Lotties, only as comparisons inside the app, such as "babies this age usually..." next to your baby\'s own numbers. Nobody would see another family\'s records, and no other family would see yours.',
                'The results would not be given or sold to anyone outside the app.',
                'Doctors: what a doctor you invited can see stays the same (the sections you share, see [People you share a baby with](#privacy-sharing-people)). A doctor could not turn this on for your baby.',
              ],
            },
          ],
        },
        {
          id: 'withdraw',
          title: 'Turning it off, and your rights',
          blocks: [
            {
              kind: 'list',
              items: [
                "The baby's Owner or any Parent could turn it off at any time, as easily as it was turned on. From then on the baby's records are no longer used: the next calculation leaves them out.",
                "Statistics already calculated are group numbers with no link to any baby, so your baby's share cannot be picked out of them. They are replaced at the next calculation, which no longer includes your baby.",
                "Your baby's records themselves would never be shared: they stay in your account, where you can still see, export and delete them.",
                'Deleting a record, the baby or your account also takes it out of the next calculation.',
                "You keep every right listed in [Your rights](#privacy-rights), including asking us whether your baby's data was used and asking us to delete it.",
              ],
            },
          ],
        },
        {
          id: 'activation',
          title: 'Before it is switched on',
          blocks: [
            {
              kind: 'p',
              text: "Before community insights starts, we will update this section with the final details (including the minimum group size and the list of statistics), change this policy's version and date (see [Changes to this policy](#privacy-changes)) and tell you in the app. A change to this policy alone never turns it on: it starts for a baby only when the baby's Owner or a Parent says yes on its own screen.",
            },
          ],
        },
      ],
    },
    {
      id: 'changes',
      title: 'Changes to this policy',
      blocks: [
        {
          kind: 'p',
          text: 'This is version {version}, last updated on {lastUpdated}. When we change the policy, we update this page and its date. For significant changes we will let you know before they apply, for example with a notice in the app. Every earlier version stays public in the [source code history]({repoUrl}).',
        },
      ],
    },
    {
      id: 'contact',
      title: 'Contact',
      blocks: [
        { kind: 'p', text: 'Questions, requests about your data and complaints: {contact}.' },
        { kind: 'p', text: 'Data protection contact (encarregado): {dpo}.' },
        {
          kind: 'p',
          text: "If you are not satisfied with our answer, you can complain to the [ANPD](https://www.gov.br/anpd/pt-br), Brazil's data protection authority.",
        },
      ],
    },
  ],
  fallbacks: {
    controller: 'the Lotties project maintainers',
    contact:
      "the project's [public issue tracker on GitHub]({issuesUrl}) for questions (do not post personal data there) or, for anything personal, a [private report to the maintainers on GitHub]({advisoryUrl})",
    dpo: 'the contact above',
  },
};
