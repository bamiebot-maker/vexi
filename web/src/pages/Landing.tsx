import { HeroPhone } from "../components/HeroPhone";
import { Logo } from "../components/Logo";
import { SiteHeader } from "../components/SiteHeader";
import { SERVICE_CODE } from "../lib/ussd";

const USSD_MENU = `Vexi Confidential cUSDT
1. Send cUSDT
2. Check Balance
3. Set Daily Cap
4. Lock / Unlock Vault
00. Cancel`;

const SMS_EXAMPLE = `> Send 15 to Mama for groceries
< Confirm: Send 15.00 cUSDT to
  Mama (+2348033334444)?
  Reply with your 4-digit PIN
  within 2 min, or CANCEL.`;

export function LandingPage() {
  return (
    <div className="page page-landing">
      <a className="skip-link" href="#main">
        Skip to content
      </a>
      <SiteHeader current="landing" />

      <main id="main">
        <section className="hero" aria-labelledby="hero-title">
          <div className="container hero-grid">
            <div className="hero-copy">
              <p className="eyebrow mono">CONFIDENTIAL PAYMENTS / BNB SMART CHAIN</p>
              <h1 id="hero-title" className="hero-title">
                Private Payments.
                <br />
                Any Phone.
                <br />
                <span className="soft">No Compromise.</span>
              </h1>
              <p className="hero-lede">
                Access confidential digital payments through ordinary feature phones using USSD and SMS, powered by BNB
                Smart Chain and Zama FHE.
              </p>
              <div className="hero-actions">
                <a className="button button-dark" href="/demo">
                  Explore the Demo <span aria-hidden="true">↗</span>
                </a>
                <a className="button button-text" href="#how-it-works">
                  How It Works <span aria-hidden="true">↓</span>
                </a>
              </div>
              <div className="hero-tech-strip">
                <span className="tech-strip-label mono">BUILT WITH</span>
                <span className="tech-item">
                  <i className="tech-dot tech-dot-yellow" aria-hidden="true" />
                  BNB Smart Chain
                </span>
                <span className="tech-item">
                  <i className="tech-dot tech-dot-orange" aria-hidden="true" />
                  Zama FHE
                </span>
              </div>
            </div>

            <div className="hero-visual">
              <HeroPhone />
            </div>
          </div>

          <div className="hero-meta-rule">
            <div className="container hero-meta-row mono">
              <span>USSD {SERVICE_CODE}</span>
              <span>PLAIN SMS</span>
              <span>ZAMA FHEVM</span>
              <span>BNB SMART CHAIN TESTNET</span>
            </div>
          </div>
        </section>

        <section className="section section-problem" aria-labelledby="problem-title">
          <div className="container problem-grid">
            <div className="section-head">
              <span className="section-index mono">01 / THE PROBLEM</span>
              <h2 id="problem-title" className="display-medium">
                Digital money moved forward.
                <br />
                <span className="soft">Access stayed behind.</span>
              </h2>
            </div>
            <div className="problem-body">
              <p className="lead">
                Digital payments should not require an expensive smartphone, a seed phrase, or a crypto wallet.
              </p>
              <p>
                For many people, the phone in their pocket is a feature phone. It sends SMS and dials USSD. It does
                not install apps.
              </p>
              <p>
                VEXI meets people on that phone. Dial a short code or send a plain text message. No download, no
                wallet setup, no gas.
              </p>
            </div>
          </div>
        </section>

        <section id="how-it-works" className="section section-how" aria-labelledby="how-title">
          <div className="container">
            <div className="section-head how-head">
              <span className="section-index mono">02 / HOW IT WORKS</span>
              <h2 id="how-title" className="display-medium">
                One short session.
                <br />
                <span className="soft">One private payment.</span>
              </h2>
            </div>

            <div className="how-grid">
              <ol className="steps">
                <li>
                  <span className="step-num mono">01</span>
                  <div>
                    <h3>Dial or text</h3>
                    <p>
                      Open VEXI on any GSM feature phone with USSD <code>{SERVICE_CODE}</code>. Or send an SMS command
                      to the VEXI number.
                    </p>
                  </div>
                </li>
                <li>
                  <span className="step-num mono">02</span>
                  <div>
                    <h3>Choose an action</h3>
                    <p>Send cUSDT, check your balance, set an encrypted daily cap, or lock and unlock your vault.</p>
                  </div>
                </li>
                <li>
                  <span className="step-num mono">03</span>
                  <div>
                    <h3>Confirm with your PIN</h3>
                    <p>
                      Every action needs your 4-digit PIN. PIN attempts are rate limited and lock after 3 failures.
                    </p>
                  </div>
                </li>
                <li>
                  <span className="step-num mono">04</span>
                  <div>
                    <h3>Settle confidentially</h3>
                    <p>
                      VEXI encrypts the amount with Zama FHE and submits it to VexiVault on BNB Smart Chain. You never
                      manage gas.
                    </p>
                  </div>
                </li>
              </ol>

              <aside className="how-card" aria-label="Example USSD menu and SMS exchange">
                <div className="how-card-top mono">
                  <span>USSD</span>
                  <span>{SERVICE_CODE}</span>
                </div>
                <pre className="how-screen">{USSD_MENU}</pre>
                <div className="how-card-rule" />
                <div className="how-card-top mono">
                  <span>PLAIN SMS</span>
                  <span>2-STEP PIN</span>
                </div>
                <pre className="how-screen">{SMS_EXAMPLE}</pre>
                <p className="how-card-note">
                  Exact reply formats from the VEXI backend. The PIN is masked in the app and never stored.
                </p>
              </aside>
            </div>
          </div>
        </section>

        <section id="privacy" className="section section-privacy" aria-labelledby="privacy-title">
          <div className="container privacy-grid">
            <div className="privacy-copy">
              <span className="section-index mono">03 / CONFIDENTIAL BY DESIGN</span>
              <h2 id="privacy-title" className="display-medium">
                Encrypted on-chain.
                <br />
                <span className="soft-light">Not just hidden in a database.</span>
              </h2>
              <p className="privacy-lead">
                Balances, transfer amounts, and daily caps live on-chain as Zama FHEVM <code>euint64</code>{" "}
                ciphertexts.
              </p>
              <p>
                The contract checks balances and spending limits without decrypting them. An over-cap or underfunded
                transfer settles as a silent zero-transfer, with the same event and gas path as a valid one.
              </p>
              <p className="privacy-honest">
                Blockchain metadata is still public. VEXI does not claim to hide transaction hashes, block times, event
                types, or salted vault hashes.
              </p>
            </div>

            <div className="privacy-panel">
              <div className="privacy-column privacy-encrypted">
                <span className="field-label mono">ENCRYPTED</span>
                <ul>
                  <li>Vault balance</li>
                  <li>Transfer amount</li>
                  <li>Daily cap</li>
                  <li>Daily spent</li>
                </ul>
                <div className="privacy-handle mono">
                  <span>on-chain type</span>
                  <span>euint64</span>
                </div>
              </div>
              <div className="privacy-column">
                <span className="field-label mono">PUBLIC</span>
                <ul>
                  <li>Transaction hash</li>
                  <li>Block timestamp</li>
                  <li>Event name</li>
                  <li>Salted vault hashes</li>
                  <li>Ciphertext handle (opaque)</li>
                  <li>Paused, frozen, and cap-set flags</li>
                </ul>
              </div>
            </div>
          </div>
        </section>

        <section id="technology" className="section section-tech" aria-labelledby="tech-title">
          <div className="container tech-grid">
            <div className="tech-copy">
              <span className="section-index mono">04 / TECHNOLOGY</span>
              <h2 id="tech-title" className="display-medium">
                A public chain.
                <br />
                <span className="soft">An encrypted vault.</span>
              </h2>
              <p className="lead">
                VexiVault is an immutable Solidity contract. Zama FHEVM provides the encrypted types and the
                coprocessor that computes on them.
              </p>
              <p>
                A relayer submits encrypted operations for phone users. Users never hold a wallet, a seed phrase, or
                gas. They only need their phone and their PIN.
              </p>
            </div>

            <ol className="stack" aria-label="VEXI technology stack">
              <li>
                <span className="stack-index mono">01</span>
                <div>
                  <h3>Feature phones</h3>
                  <p>USSD {SERVICE_CODE} and plain SMS. No app install.</p>
                </div>
                <span className="stack-tag mono">EDGE</span>
              </li>
              <li>
                <span className="stack-index mono">02</span>
                <div>
                  <h3>VEXI backend</h3>
                  <p>Webhook handlers, PIN checks, rate limits, and a transaction queue.</p>
                </div>
                <span className="stack-tag mono">SERVICE</span>
              </li>
              <li>
                <span className="stack-index mono">03</span>
                <div>
                  <h3>VexiVault</h3>
                  <p>Solidity contract with encrypted balances, caps, and daily spend.</p>
                </div>
                <span className="stack-tag mono">CONTRACT</span>
              </li>
              <li>
                <span className="stack-index mono">04</span>
                <div>
                  <h3>Zama FHEVM</h3>
                  <p>FHE coprocessor, access control lists, and authorized decryption.</p>
                </div>
                <span className="stack-tag mono">FHE</span>
              </li>
              <li>
                <span className="stack-index mono">05</span>
                <div>
                  <h3>BNB Smart Chain</h3>
                  <p>Chain 97 testnet settles the vault and makes activity publicly verifiable.</p>
                </div>
                <span className="stack-tag mono">SETTLEMENT</span>
              </li>
            </ol>
            <p className="tech-note">
              Local development runs the same contract on the Hardhat FHEVM mock, chain 31337. The demo labels the
              active mode so local and testnet data are never mixed.
            </p>
          </div>
        </section>

        <section className="section section-observer-intro" aria-labelledby="observer-intro-title">
          <div className="container observer-intro-grid">
            <div>
              <span className="section-index mono">05 / PUBLIC OBSERVER</span>
              <h2 id="observer-intro-title" className="display-medium">
                Anyone can verify.
                <br />
                <span className="soft">No one can read the balance.</span>
              </h2>
              <p className="lead">
                The public observer reads the chain directly from RPC. It shows events, transaction hashes, block
                timestamps, and ciphertext handles.
              </p>
              <p>
                It cannot show amounts, balances, spending limits, or phone numbers. Open the demo to watch it read
                chain data while the phone simulator runs in a separate pane.
              </p>
              <a className="button button-dark" href="/demo">
                Open the Public Observer <span aria-hidden="true">↗</span>
              </a>
            </div>

            <div className="observer-spec" aria-label="Observer data fields">
              <div className="observer-spec-head mono">
                <span>READ DIRECTLY FROM RPC</span>
                <span>READ-ONLY</span>
              </div>
              <ul className="observer-spec-list mono">
                <li>
                  <span className="spec-key">event</span>
                  <span>Deposited(phoneHash)</span>
                </li>
                <li>
                  <span className="spec-key">event</span>
                  <span>Transferred(fromHash, toHash, day)</span>
                </li>
                <li>
                  <span className="spec-key">event</span>
                  <span>DailyCapUpdated(phoneHash, active)</span>
                </li>
                <li>
                  <span className="spec-key">event</span>
                  <span>VaultFreezeChanged(phoneHash, frozen)</span>
                </li>
                <li>
                  <span className="spec-key">view</span>
                  <span>balanceOf(phoneHash) → bytes32 handle</span>
                </li>
                <li>
                  <span className="spec-key">view</span>
                  <span>dailyCapOf(phoneHash) → bytes32 handle</span>
                </li>
                <li>
                  <span className="spec-key">view</span>
                  <span>paused() → bool</span>
                </li>
              </ul>
              <div className="observer-spec-foot mono">No plaintext amount · No plaintext balance · No phone number</div>
            </div>
          </div>
        </section>

        <section className="section section-cta" aria-labelledby="cta-title">
          <div className="container cta-inner">
            <span className="section-index mono">06 / THE DEMO</span>
            <h2 id="cta-title" className="cta-title">
              See the phone.
              <br />
              <span className="soft-light">See the chain.</span>
            </h2>
            <p>Try the simulator with real backend replies. Watch the observer read the same chain independently.</p>
            <div className="cta-actions">
              <a className="button button-yellow" href="/demo">
                Launch the Demo <span aria-hidden="true">↗</span>
              </a>
              <span className="cta-code mono">{SERVICE_CODE}</span>
            </div>
          </div>
        </section>
      </main>

      <footer className="site-footer">
        <div className="container footer-grid">
          <div className="footer-brand">
            <Logo />
            <p>Confidential cUSDT over USSD and SMS. Built on BNB Smart Chain with Zama FHEVM.</p>
          </div>
          <nav className="footer-links" aria-label="Footer">
            <a href="#how-it-works">How It Works</a>
            <a href="#privacy">Privacy</a>
            <a href="#technology">Technology</a>
            <a href="/demo">Demo</a>
          </nav>
          <p className="footer-note mono">TESTNET SOFTWARE · NO REAL FUNDS</p>
        </div>
      </footer>
    </div>
  );
}
