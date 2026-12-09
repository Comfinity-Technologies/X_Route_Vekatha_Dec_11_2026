import React from 'react';
import {
  AlertTriangle,
  Bike,
  CircleHelp,
  CreditCard,
  Gauge,
  HeartHandshake,
  LocateFixed,
  MessageCircle,
  Navigation,
  Siren,
  TrafficCone,
  UserRound,
} from 'lucide-react';

// The driver's user manual: short, plain steps for everything in the app.
const TOPICS = [
  {
    id: 'start',
    Icon: UserRound,
    title: 'Getting started',
    steps: [
      'Tap Sign Up and enter your name, driving licence number, a password and an emergency contact (someone we call if you press SOS).',
      'Add a photo if you like, so other drivers can recognise you.',
      'Finish the quick check: type the code sent to your phone, or use fingerprint, face or QR.',
      'Next time, just Login with your licence number and password. You stay signed in until you tap Logout.',
    ],
    goTo: { tab: 'auth', label: 'Open my profile' },
  },
  {
    id: 'trip',
    Icon: Navigation,
    title: 'Plan a trip',
    steps: [
      'On your phone, the map opens after you log in. Tap "Search here" at the top, enter where you start (or tap the location button for where you are now) and where you are going. On a computer, use "Where to?" beside the map.',
      'You will see the time for Car and for Bike. Tap the one you are using.',
      'Check the route: the traffic, and every signal on the way with the colour it should be when you get there.',
      'Tap Start. The map opens and guides you turn by turn, with voice. When you end the trip you come back to the map.',
    ],
    goTo: { tab: 'home', label: 'Go to the map' },
  },
  {
    id: 'bike',
    Icon: Bike,
    title: 'Car or Bike',
    steps: [
      'Car: drives at your chosen speed and checks your seat belt and doors.',
      'Bike: rides up to 45 km/h, gets through slow traffic faster, and checks your helmet instead of a seat belt.',
      'Pick the right one before you tap Start, so the time and safety alerts are right for you.',
    ],
  },
  {
    id: 'signals',
    Icon: TrafficCone,
    title: 'Traffic signals & traffic',
    steps: [
      'While you drive, the top of the screen shows the next signal, its colour and how many seconds are left.',
      'Follow the suggested speed to reach signals while they are green, with less stopping.',
      'Open the Traffic tab at the bottom to see slow parts of the road ahead.',
    ],
  },
  {
    id: 'hazard',
    Icon: AlertTriangle,
    title: 'Road warnings from other drivers (V2V)',
    steps: [
      'Tap the warning button while driving to report a crash, traffic jam, road works, closed road, police check or flooding. Drivers coming your way are told.',
      'If someone reports a problem on your route, a warning appears at the top. Tap Take alternate route to go around it, or Dismiss to keep your route.',
      'You can also write a short message to other drivers from the V2V tab on the map.',
    ],
  },
  {
    id: 'chat',
    Icon: MessageCircle,
    title: 'Nearby chat',
    steps: [
      'Open Chat to see what drivers within 30 km are saying: flooded roads, crowds, closed shops, places to park.',
      'Choose Road update to share news, or Looking for to ask if anyone has seen something (a lost bag, a stolen bike, a pet). Add a photo with the camera button.',
      'You can only type or send photos when your vehicle has stopped. While driving, new messages are read out to you.',
      'If you see what someone is looking for, tap "I\'ve seen this": they get your location, even while you drive.',
      'Tap Directions to go to where a message was sent. Tap Report on anything abusive or wrong.',
      'Messages disappear after a few hours (Looking for posts after a day). Never share someone\'s personal details.',
    ],
    goTo: { tab: 'chat', label: 'Open Chat' },
  },
  {
    id: 'sos',
    Icon: Siren,
    title: 'In an emergency (SOS)',
    steps: [
      'Open SOS, say what happened (optional) and tap SEND SOS.',
      'Your emergency contact is told where you are, and other Vegatha drivers nearby see you on their map so they can come to help.',
      'Ambulance priority turns traffic signals green for the ambulance.',
      'You can see which drivers are on their way to you.',
      'When you are safe, tap "I\'m safe now — turn off SOS".',
    ],
    goTo: { tab: 'sos', label: 'Open SOS' },
    urgent: true,
  },
  {
    id: 'help-others',
    Icon: HeartHandshake,
    title: 'Helping another driver',
    steps: [
      'When a driver near you presses SOS you hear a siren and see a red SOS card with how far away they are. They also show as a red SOS pin on your map.',
      'Tap Go help: the app plans the way there and starts guiding you. The driver is told that you are coming.',
      'Tap Call to phone them, or Dismiss to hide the card. The pin stays on the map until they are safe.',
    ],
  },
  {
    id: 'vehicle',
    Icon: Gauge,
    title: 'My vehicle',
    steps: [
      'My Vehicle shows your speed, seat belt or helmet, doors, tyre pressure and fuel.',
      'Green means all good, amber means check soon and red means act now. The same alerts pop up while you drive.',
      'Lock your vehicle from here. For safety it only locks when the vehicle has fully stopped.',
    ],
    goTo: { tab: 'safety', label: 'Open My Vehicle' },
  },
  {
    id: 'pay',
    Icon: CreditCard,
    title: 'Parking, fuel & payments',
    steps: [
      'Parking & Pay lists parking, fuel, EV charging and CNG stations near your route.',
      'Pay a bill or toll by tapping Pay, scanning the QR code with any UPI app, then tapping I\'ve paid.',
      'Goods vehicles can create transport bills there too.',
    ],
    goTo: { tab: 'commerce', label: 'Open Parking & Pay' },
  },
  {
    id: 'gps',
    Icon: LocateFixed,
    title: 'Using your phone\'s GPS',
    steps: [
      'In the trip planner, set "My location from" to Phone GPS so the map follows where you really are.',
      'Allow location when the phone asks. If you said no before, allow it for this site in your browser settings.',
      'If you leave the route, the app finds a new way automatically.',
    ],
  },
];

const FAQ = [
  {
    q: 'It says "No internet" at the top.',
    a: 'Maps and guidance keep working, but SOS alerts and road warnings from other drivers need internet. They come back on their own when you are connected again.',
  },
  {
    q: 'I can\'t hear the voice guidance.',
    a: 'Check that your phone is not on silent, and that the speaker button on the navigation screen is not muted.',
  },
  {
    q: 'The arrival time looks wrong.',
    a: 'Make sure you picked the right one of Car or Bike. Times also change with traffic.',
  },
];

export default function HelpPanel({ onGoTo }) {
  return (
    <div className="help-page">
      <div className="card">
        <h2 className="card-title" style={{ marginBottom: 6 }}>
          <CircleHelp size={20} />
          How to use Vegatha
        </h2>
        <p className="muted" style={{ margin: 0 }}>
          Tap a topic to see the steps. In danger? Go straight to <strong>SOS</strong>.
        </p>
      </div>

      <div className="help-list">
        {TOPICS.map((t) => (
          <details key={t.id} className={`card help-topic${t.urgent ? ' urgent' : ''}`}>
            <summary>
              <span className="help-icon">
                <t.Icon size={18} />
              </span>
              {t.title}
            </summary>
            <ol className="help-steps">
              {t.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>
            {t.goTo && (
              <button type="button" className="btn btn-sm" onClick={() => onGoTo(t.goTo.tab)}>
                {t.goTo.label} →
              </button>
            )}
          </details>
        ))}
      </div>

      <div className="card">
        <h3 className="card-title" style={{ marginBottom: 10 }}>
          Common questions
        </h3>
        <div className="list-stack">
          {FAQ.map((f) => (
            <div key={f.q}>
              <div style={{ fontWeight: 700 }}>{f.q}</div>
              <div className="muted" style={{ color: 'var(--text)' }}>
                {f.a}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
