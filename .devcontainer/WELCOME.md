# Scalengi in a Codespace

This Codespace runs Scalengi with **Thermalis Industries**, a demo industrial group. Its diagrams, inventories and responsibilities describe a landscape built on real products, such as SAP S/4HANA, Siemens Opcenter, Salesforce and Azure.

The first start takes 3 to 5 minutes. When it is done, the terminal prints the address, the e-mail and the password, and Scalengi opens in a new browser tab. The Codespace generates its own password, so nobody else knows it.

If the tab did not open, go to the **Ports** tab and open port 8080 (globe icon). To print the address and the sign-in details again, run:

```bash
python3 .devcontainer/demo.py
```

Some things to try:

- **Catalogs → Business processes**: open "Process a customer order", then switch to presentation mode.
- **Inventories → Applications**: SAP S/4HANA, its flows and the diagrams it appears in.
- **Catalogs → IT architecture**: the plant application view in ArchiMate and the MES context in C4.

The port is private: only your GitHub account can open it. The data lives in this Codespace and goes away when you delete it.

To install Scalengi on your own machine, follow the [README](../README.md#install).
